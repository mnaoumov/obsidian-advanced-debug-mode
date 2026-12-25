import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App } from 'obsidian';

import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';
import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import {
  invokeAsyncSafely,
  setTimeoutAsync
} from '@mnaoumov/typescript-lib/async';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  AllocationCulprit,
  SamplingHeapProfile
} from './allocation-profile.ts';
import type { HeapProfilerClient } from './heap-profiler-client.ts';
import type {
  MemorySample,
  VaultEventCounts
} from './memory-monitor.ts';

import { CommandActivityTracker } from '../diagnostics/command-activity.ts';
import { appendToTrail } from '../diagnostics/logs.ts';
import {
  appendAllocationCulpritNoticeText,
  appendAllocationSummary,
  formatAllocationSummary,
  getAllocationCulprit,
  summarizeAllocationsBySource
} from './allocation-profile.ts';
import {
  createEmptyVaultEventCounts,
  formatBytes,
  formatStatusBarText,
  formatTrailLine,
  getAllocationProfileFileName,
  getExposedGc,
  getHeapGrowthPerMinute,
  getHeapSnapshotFileName,
  getHeapUsageInPercent,
  getMemoryLevel,
  hasEnoughDiskSpaceForSnapshot,
  hasEnoughHeapHeadroomForSnapshot,
  MEMORY_TRAIL_FILE_NAME,
  MemoryHistory,
  MemoryLevel
} from './memory-monitor.ts';

// What outlives a reload of the component on a settings change: the critical snapshot is written once per app session.
export interface MemoryMonitorSessionState {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Set once the critical snapshot is written, and shared with the facade.
  hasWrittenCriticalSnapshot: boolean;
}

interface DesktopMemoryMonitorComponentConstructorParams {
  readonly addStatusBarItem: () => HTMLElement;
  readonly app: App;
  readonly fs: NodeFs;
  readonly getResidentSetSizeInBytes: () => number;
  // `null` where the sampling heap profiler cannot be reached.
  readonly heapProfilerClient: HeapProfilerClient | null;
  // The memory subfolder of the logs folder.
  readonly logsFolder: string;
  readonly now: () => number;
  readonly onStatusBarClick: () => void;
  readonly path: NodePath;
  // This plugin's id: its own allocations are never offered for disabling.
  readonly pluginId: string;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  readonly sessionState: MemoryMonitorSessionState;
  readonly v8: NodeV8;
}
type MutableVaultEventCounts = {
  -readonly [Key in keyof VaultEventCounts]: VaultEventCounts[Key];
};

// The Node.js built-ins this component uses, narrowed to what it calls. The facade `require()`s them behind
// `Platform.isDesktop` and hands them down, so no module reaches them through a static import.
type NodeFs = Pick<typeof import('node:fs'), 'appendFileSync' | 'mkdirSync' | 'renameSync' | 'statfsSync' | 'statSync' | 'writeFileSync'>;

type NodePath = Pick<typeof import('node:path'), 'join'>;

type NodeV8 = Pick<typeof import('node:v8'), 'getHeapSpaceStatistics' | 'getHeapStatistics' | 'writeHeapSnapshot'>;

const HISTORY_CAPACITY = 360;
const MILLISECONDS_IN_SECOND = 1000;
// Lets a notice paint before a snapshot blocks the renderer for seconds or minutes.
const PAINT_DELAY_IN_MILLISECONDS = 100;
const STATUS_BAR_CLASS = 'advanced-debug-mode-memory-status';
// The heap swings past the warning threshold every minute under churn, so an automatic profile is written at most this often.
const AUTOMATIC_PROFILE_INTERVAL_IN_MILLISECONDS = 300_000;
// How many sources the trail line names.
const ALLOCATION_SUMMARY_SOURCE_COUNT = 8;
// What the commands pass as the reason, and the file name of what they write ends with.
const MANUAL_REASON = 'manual';

export class DesktopMemoryMonitorComponent extends MonkeyAroundComponent {
  private readonly addStatusBarItem: () => HTMLElement;
  private readonly app: App;
  private readonly commandActivityTracker: CommandActivityTracker;
  private readonly fs: NodeFs;
  private readonly getResidentSetSizeInBytes: () => number;
  private readonly heapProfilerClient: HeapProfilerClient | null;
  private readonly history = new MemoryHistory(HISTORY_CAPACITY);
  private isSamplingAllocations = false;
  private isTrailFailureLogged = false;
  private isWritingAllocationProfile = false;
  private lastAutomaticProfileAt: null | number = null;
  private lastLevel = MemoryLevel.Normal;
  private readonly logsFolder: string;
  private readonly now: () => number;
  private readonly onStatusBarClick: () => void;
  private readonly path: NodePath;
  private readonly pluginId: string;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  // When the sampler's current window started, set with `isSamplingAllocations`: a profile covers the allocations since then.
  private samplingStartedAt = 0;
  private readonly sessionState: MemoryMonitorSessionState;
  private readonly v8: NodeV8;
  private vaultEventCounts: MutableVaultEventCounts = createEmptyVaultEventCounts();

  public constructor(params: DesktopMemoryMonitorComponentConstructorParams) {
    super();
    this.addStatusBarItem = params.addStatusBarItem;
    this.app = params.app;
    this.fs = params.fs;
    this.getResidentSetSizeInBytes = params.getResidentSetSizeInBytes;
    this.heapProfilerClient = params.heapProfilerClient;
    this.logsFolder = params.logsFolder;
    this.now = params.now;
    this.onStatusBarClick = params.onStatusBarClick;
    this.path = params.path;
    this.pluginId = params.pluginId;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.sessionState = params.sessionState;
    this.v8 = params.v8;
    this.commandActivityTracker = new CommandActivityTracker(this.now);
  }

  public collectGarbage(): void {
    const gc = getExposedGc();
    if (!gc) {
      this.pluginNoticeComponent.showNotice('Garbage collection is not exposed. Start Obsidian with --js-flags=--expose-gc.');
      return;
    }

    const before = this.v8.getHeapStatistics().used_heap_size;
    gc();
    const after = this.v8.getHeapStatistics().used_heap_size;
    this.pluginNoticeComponent.showNotice(`Garbage collected: heap ${formatBytes(before)} -> ${formatBytes(after)}.`);
  }

  public getHistory(): readonly MemorySample[] {
    return this.history.getSamples();
  }

  /**
   * The memory trail's path, or `null` while the logs are off.
   *
   * @returns The path, or `null`.
   */
  public getTrailFilePath(): null | string {
    return this.pluginSettingsComponent.settings.shouldKeepLogs ? this.path.join(this.logsFolder, MEMORY_TRAIL_FILE_NAME) : null;
  }

  public isAllocationSamplingActive(): boolean {
    return this.isSamplingAllocations;
  }

  public override onload(): void {
    const settings = this.pluginSettingsComponent.settings;
    if (!settings.shouldMonitorMemory) {
      return;
    }

    this.registerMethodPatch({
      $object: this.app.commands,
      methodName: 'executeCommand',
      patchHandler: ({ originalArguments: [command, ...rest], originalMethodBound }) => originalMethodBound(this.commandActivityTracker.wrapCommand(command), ...rest)
    });
    this.registerVaultEventCounters();

    const statusBarItem = this.addStatusBarItem();
    statusBarItem.addClass(STATUS_BAR_CLASS);
    statusBarItem.setAttribute('aria-label', 'Memory history');
    this.registerDomEvent(statusBarItem, 'click', this.onStatusBarClick);
    this.register(() => {
      statusBarItem.remove();
    });

    this.sample(statusBarItem, 'start');
    if (settings.shouldSampleAllocations) {
      this.startAllocationSampling();
    }

    this.registerInterval(window.setInterval(() => {
      this.sample(statusBarItem);
    }, settings.memorySampleIntervalInSeconds * MILLISECONDS_IN_SECOND));
  }

  /**
   * Writes a trail line for something another component did, such as long stack traces pausing under a full heap.
   * Like every trail line, it carries a sample, and so starts a new interval of vault event counts.
   *
   * @param $event - What happened.
   */
  public recordEvent($event: string): void {
    this.appendTrail(this.readSample(), $event);
  }

  public async takeHeapSnapshot(reason: string): Promise<null | string> {
    const folder = this.logsFolder;
    const usedHeapBytes = this.v8.getHeapStatistics().used_heap_size;
    let freeBytes: number;
    try {
      this.fs.mkdirSync(folder, { recursive: true });
      const fsStats = this.fs.statfsSync(folder);
      freeBytes = fsStats.bavail * fsStats.bsize;
    } catch (error) {
      console.error('Could not prepare the heap snapshot folder', { error, folder });
      this.pluginNoticeComponent.showNotice(`Could not prepare the heap snapshot folder ${folder}. See the console.`);
      return null;
    }

    const heapLimitBytes = this.v8.getHeapStatistics().heap_size_limit;
    if (!hasEnoughHeapHeadroomForSnapshot(heapLimitBytes, usedHeapBytes)) {
      // Writing the snapshot takes about the used heap again, so at this point it is what runs the renderer out of memory.
      const headroom = formatBytes(heapLimitBytes - usedHeapBytes);
      this.appendTrail(this.readSample(), `snapshot skipped: heap headroom ${headroom} is below the used heap ${formatBytes(usedHeapBytes)}`);
      this.pluginNoticeComponent.showNotice(
        `Heap snapshot skipped: only ${headroom} of heap headroom is left, and writing a snapshot of ${formatBytes(usedHeapBytes)} takes about that much again.${this.isSamplingAllocations ? ' Writing an allocation profile instead.' : ''}`
      );
      if (this.isSamplingAllocations) {
        await this.writeAllocationProfile(reason);
      }

      return null;
    }

    if (!hasEnoughDiskSpaceForSnapshot(freeBytes, usedHeapBytes)) {
      this.pluginNoticeComponent.showNotice(
        `Heap snapshot skipped: ${formatBytes(freeBytes)} free in ${folder}, with ${formatBytes(usedHeapBytes)} of heap to write.`
      );
      return null;
    }

    const filePath = this.path.join(folder, getHeapSnapshotFileName(this.now(), reason));
    this.pluginNoticeComponent.showNotice(`Writing a heap snapshot of ${formatBytes(usedHeapBytes)}. Obsidian stops responding until it is done.`);
    await setTimeoutAsync(PAINT_DELAY_IN_MILLISECONDS);
    const writtenPath = this.v8.writeHeapSnapshot(filePath);
    this.appendTrail(this.readSample(), `snapshot ${writtenPath}`);
    this.pluginNoticeComponent.showNotice(`Heap snapshot written to ${writtenPath}. Open it in DevTools, Memory tab, Load.`);
    return writtenPath;
  }

  /**
   * Writes what the sampler recorded since it started, or since the last profile, as a `.heapprofile` in the logs folder,
   * puts the allocated bytes per source in the trail, and starts the next window.
   */
  public async writeAllocationProfile(reason: string): Promise<null | string> {
    // The automatic callers check that the sampler runs, so this is reached only from the command.
    if (!this.heapProfilerClient || !this.isSamplingAllocations) {
      this.pluginNoticeComponent.showNotice('The allocation sampler is not running. Turn on "Sample allocations" in the settings.');
      return null;
    }

    if (this.isWritingAllocationProfile) {
      return null;
    }

    this.isWritingAllocationProfile = true;
    try {
      const windowStartedAt = this.samplingStartedAt;
      const profile = await this.heapProfilerClient.stopSampling();
      const windowInMilliseconds = this.now() - windowStartedAt;
      this.isSamplingAllocations = false;
      this.startAllocationSampling();

      const filePath = this.saveAllocationProfile(profile, reason);
      const totals = summarizeAllocationsBySource(profile);
      const summary = formatAllocationSummary(totals, formatBytes, ALLOCATION_SUMMARY_SOURCE_COUNT);
      if (filePath !== null) {
        this.appendTrail(this.readSample(), `allocations ${filePath}: ${summary}`);
      }
      console.warn(`Allocations by source, ${filePath === null ? 'not saved because the logs are off' : `written to ${filePath}`}`, totals.map((total) => ({ allocated: formatBytes(total.bytes), source: total.source })));
      if (reason === MANUAL_REASON) {
        this.pluginNoticeComponent.showNotice(createFragment((f) => {
          f.appendText(`Allocation profile written to ${String(filePath)}. Allocated by: `);
          appendAllocationSummary(f, { formatBytes, getPluginName: (pluginId) => this.getPluginName(pluginId), limit: ALLOCATION_SUMMARY_SOURCE_COUNT, totals });
          f.appendText('.');
        }));
      }

      const culprit = getAllocationCulprit(totals, this.pluginId);
      if (culprit) {
        this.showAllocationCulpritNotice(culprit, windowInMilliseconds);
      }

      return filePath;
    } catch (error) {
      console.error('Could not write the allocation profile', { error });
      return null;
    } finally {
      this.isWritingAllocationProfile = false;
    }
  }

  private appendTrail(sample: MemorySample, $event?: string): void {
    const settings = this.pluginSettingsComponent.settings;
    const trailFilePath = this.getTrailFilePath();
    if (!settings.shouldMonitorMemory || trailFilePath === null) {
      return;
    }

    try {
      this.fs.mkdirSync(this.logsFolder, { recursive: true });
      appendToTrail({
        filePath: trailFilePath,
        fs: this.fs,
        line: formatTrailLine(sample, $event),
        maxSizeInMegabytes: settings.trailMaxSizeInMegabytes
      });
    } catch (error) {
      if (!this.isTrailFailureLogged) {
        this.isTrailFailureLogged = true;
        console.error('Could not write the memory trail', { error, trailFilePath });
      }
    }
  }

  // Saved, like the Disable button on Obsidian's own slow-plugin message, so the plugin stays off after the restart a crash forces.
  private async disablePlugin(pluginId: string, name: string): Promise<void> {
    await this.app.plugins.disablePluginAndSave(pluginId);
    this.pluginNoticeComponent.showNotice(createFragment((f) => {
      f.appendText('Disabled ');
      appendCodeBlock(f, name);
      f.appendText('. Turn it back on in Settings -> Community plugins.');
    }));
  }

  private getPluginName(pluginId: string): null | string {
    return this.app.plugins.manifests[pluginId]?.name ?? null;
  }

  private getSamplerHint(): string {
    return this.pluginSettingsComponent.settings.shouldSampleAllocations ? '' : ' Turn on "Sample allocations" to name the plugin behind it.';
  }

  private invokeSnapshot(): void {
    this.takeHeapSnapshot('critical').catch((error: unknown) => {
      console.error('Could not write the heap snapshot', { error });
    });
  }

  private logSuspects(sample: MemorySample, level: MemoryLevel): void {
    const spaces = this.v8.getHeapSpaceStatistics()
      .map((space) => ({ space: space.space_name, used: formatBytes(space.space_used_size), usedBytes: space.space_used_size }))
      .sort((a, b) => b.usedBytes - a.usedBytes)
      .map(({ space, used }) => ({ space, used }));
    const growthPerMinute = getHeapGrowthPerMinute(this.history.getSamples());
    console.warn(`Memory ${level}: heap ${formatStatusBarText(sample)}`, {
      activity: sample.activity,
      growthPerMinute: growthPerMinute === null ? null : `${formatBytes(growthPerMinute)}/min`,
      heapSpaces: spaces,
      residentSetSize: formatBytes(sample.residentSetSizeBytes),
      trail: this.getTrailFilePath()
    });
  }

  private maybeWriteAutomaticAllocationProfile(reason: string): void {
    if (!this.isSamplingAllocations) {
      return;
    }

    const now = this.now();
    if (this.lastAutomaticProfileAt !== null && now - this.lastAutomaticProfileAt < AUTOMATIC_PROFILE_INTERVAL_IN_MILLISECONDS) {
      return;
    }

    this.lastAutomaticProfileAt = now;
    // `writeAllocationProfile` reports its own failures.
    invokeAsyncSafely(() => this.writeAllocationProfile(reason));
  }

  private onCritical(sample: MemorySample): void {
    this.logSuspects(sample, MemoryLevel.Critical);
    const settings = this.pluginSettingsComponent.settings;
    const shouldWriteSnapshot = settings.shouldKeepLogs && settings.shouldWriteHeapSnapshotOnCritical && !this.sessionState.hasWrittenCriticalSnapshot;
    this.pluginNoticeComponent.showNotice(
      `Heap at ${getHeapUsageInPercent(sample).toFixed(0)}% of its limit (${formatBytes(sample.usedHeapBytes)}): Obsidian may crash.${shouldWriteSnapshot ? ' Writing a heap snapshot.' : ''} Details in the console.${this.getSamplerHint()}`
    );
    if (!shouldWriteSnapshot) {
      this.maybeWriteAutomaticAllocationProfile('critical');
      return;
    }

    this.sessionState.hasWrittenCriticalSnapshot = true;
    this.invokeSnapshot();
  }

  private onWarning(sample: MemorySample): void {
    this.logSuspects(sample, MemoryLevel.Warning);
    this.maybeWriteAutomaticAllocationProfile('warning');
    this.pluginNoticeComponent.showNotice(
      `Heap at ${getHeapUsageInPercent(sample).toFixed(0)}% of its limit (${formatBytes(sample.usedHeapBytes)}). Details in the console.${this.getSamplerHint()}`
    );
  }

  private readSample(): MemorySample {
    const heapStatistics = this.v8.getHeapStatistics();
    return {
      activity: this.commandActivityTracker.getActivity(),
      externalBytes: heapStatistics.external_memory,
      heapLimitBytes: heapStatistics.heap_size_limit,
      residentSetSizeBytes: this.getResidentSetSizeInBytes(),
      timestamp: this.now(),
      totalHeapBytes: heapStatistics.total_heap_size,
      usedHeapBytes: heapStatistics.used_heap_size,
      vaultEvents: this.takeVaultEventCounts()
    };
  }

  private registerVaultEventCounters(): void {
    const { metadataCache, vault } = this.app;
    this.registerEvent(vault.on('create', () => {
      this.vaultEventCounts.create++;
    }));
    this.registerEvent(vault.on('modify', () => {
      this.vaultEventCounts.modify++;
    }));
    this.registerEvent(vault.on('delete', () => {
      this.vaultEventCounts.delete++;
    }));
    this.registerEvent(vault.on('rename', () => {
      this.vaultEventCounts.rename++;
    }));
    this.registerEvent(metadataCache.on('changed', () => {
      this.vaultEventCounts.metadataChanged++;
    }));
  }

  private sample(statusBarItem: HTMLElement, $event?: string): MemorySample {
    const sample = this.readSample();
    this.history.add(sample);

    const settings = this.pluginSettingsComponent.settings;
    const level = getMemoryLevel(sample, {
      criticalThresholdInPercent: settings.memoryCriticalThresholdInPercent,
      warningThresholdInPercent: settings.memoryWarningThresholdInPercent
    });
    updateStatusBar(statusBarItem, sample, level);
    this.appendTrail(sample, $event);

    const previousLevel = this.lastLevel;
    this.lastLevel = level;
    if (level === MemoryLevel.Critical && previousLevel !== MemoryLevel.Critical) {
      this.onCritical(sample);
    } else if (level === MemoryLevel.Warning && previousLevel === MemoryLevel.Normal) {
      this.onWarning(sample);
    }

    return sample;
  }

  // One the user asked for is saved whether the logs are kept or not.
  private saveAllocationProfile(profile: SamplingHeapProfile, reason: string): null | string {
    if (reason !== MANUAL_REASON && !this.pluginSettingsComponent.settings.shouldKeepLogs) {
      return null;
    }

    const filePath = this.path.join(this.logsFolder, getAllocationProfileFileName(this.now(), reason));
    this.fs.mkdirSync(this.logsFolder, { recursive: true });
    this.fs.writeFileSync(filePath, JSON.stringify(profile));
    return filePath;
  }

  private showAllocationCulpritNotice(culprit: AllocationCulprit, windowInMilliseconds: number): void {
    const name = this.getPluginName(culprit.pluginId) ?? culprit.pluginId;
    this.pluginNoticeComponent.showNotice(
      createFragment((f) => {
        appendAllocationCulpritNoticeText(f, { culprit, formatBytes, getPluginName: (pluginId) => this.getPluginName(pluginId), windowInMilliseconds });
        f.createEl('br');
        f.createEl('button', {}, (button) => {
          // In a `span`, because a button is a flex box, which drops the space before the name.
          const label = button.createSpan({ text: 'Disable ' });
          appendCodeBlock(label, name);
          button.addEventListener('click', () => {
            button.disabled = true;
            invokeAsyncSafely(() => this.disablePlugin(culprit.pluginId, name));
          });
        });
      }),
      {
        // Kept until closed: the user may be away while the heap grows. Nothing is disabled unless the button is pressed.
        shouldHideOnClick: false
      }
    );
  }

  private startAllocationSampling(): void {
    const client = this.heapProfilerClient;
    if (!client) {
      console.warn('The allocation sampler cannot start: the sampling heap profiler is not reachable in this window.');
      return;
    }

    client.startSampling().then(() => {
      if (!this._loaded) {
        client.stopSampling().catch((error: unknown) => {
          console.error('Could not stop the allocation sampler', { error });
        });
        return;
      }

      this.isSamplingAllocations = true;
      this.samplingStartedAt = this.now();
    }).catch((error: unknown) => {
      console.error('Could not start the allocation sampler', { error });
    });

    this.register(() => {
      if (!this.isSamplingAllocations) {
        return;
      }

      this.isSamplingAllocations = false;
      client.stopSampling().catch((error: unknown) => {
        console.error('Could not stop the allocation sampler', { error });
      });
    });
  }

  // Every trail line carries the counts since the line before it, so taking them starts the next interval.
  private takeVaultEventCounts(): VaultEventCounts {
    const counts = this.vaultEventCounts;
    this.vaultEventCounts = createEmptyVaultEventCounts();
    return counts;
  }
}

function updateStatusBar(statusBarItem: HTMLElement, sample: MemorySample, level: MemoryLevel): void {
  statusBarItem.setText(formatStatusBarText(sample));
  statusBarItem.toggleClass(`${STATUS_BAR_CLASS}-warning`, level === MemoryLevel.Warning);
  statusBarItem.toggleClass(`${STATUS_BAR_CLASS}-critical`, level === MemoryLevel.Critical);
}
