import type { App } from 'obsidian';

import { registerAsyncEvent } from '@mnaoumov/obsidian-lib/components/async-events-component';
import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';

import type { LogsComponent } from '../diagnostics/logs-component.ts';
import type {
  FreezeProfilerComponent,
  FreezeProfilerHost
} from '../freeze-profiler/freeze-profiler-component.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  FreezeRecord,
  LongAnimationFrameEntryLike
} from './freeze-monitor.ts';

import { CommandActivityTracker } from '../diagnostics/command-activity.ts';
import { LogSubfolder } from '../diagnostics/logs.ts';
import { FreezeHistoryModal } from './freeze-history-modal.ts';
import {
  buildFreezeRecordFromLongAnimationFrame,
  buildUnattributedFreezeRecord,
  formatFreezeStatusBarText,
  formatFreezeTrailLine,
  FreezeEntryType,
  FreezeHistory
} from './freeze-monitor.ts';
import {
  createProcessorTimeReader,
  HiddenWindowHeartbeatComponent
} from './hidden-window-heartbeat-component.ts';

/**
 * Appends the freeze trail lines. Desktop only: mobile has no Node.js `fs`.
 */
export interface FreezeTrailWriter {
  readonly append: (line: string) => void;
  readonly getFilePath: () => string;
}

/**
 * A `long-animation-frame` or `longtask` entry, as far as the component reads it: a `longtask` entry has no
 * `blockingDuration` and no `scripts`.
 */
export type ObservedPerformanceEntry = Partial<Pick<LongAnimationFrameEntryLike, 'blockingDuration' | 'scripts'>> & Pick<LongAnimationFrameEntryLike, 'duration' | 'startTime'>;

/**
 * What the component needs of `PerformanceObserver`, so the tests can drive it.
 */
export interface PerformanceObserverApi {
  readonly create: (callback: (entries: readonly ObservedPerformanceEntry[]) => void) => PerformanceObserverLike;
  readonly supportedEntryTypes: readonly string[];
}

interface FreezeMonitorComponentConstructorParams {
  readonly addStatusBarItem: () => HTMLElement;
  readonly app: App;
  // Builds the freeze profiler, which runs as a child while the monitor and `shouldProfileFreezes` are on; left out, no profiler.
  readonly createFreezeProfiler?: (host: FreezeProfilerHost) => FreezeProfilerComponent;
  // The process's own processor time unless a test passes its own; `null` runs no heartbeat, as off the desktop app.
  readonly getProcessorTimeInMilliseconds?: (() => number) | null;
  readonly logsComponent: LogsComponent;
  // `Date.now()` unless a test passes its own clock.
  readonly now?: () => number;
  // `performance.now()` unless a test passes its own clock.
  readonly performanceNow?: () => number;
  // The browser's `PerformanceObserver` unless a test passes its own.
  readonly performanceObserverApi?: PerformanceObserverApi;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // The main window's document unless a test passes its own.
  readonly targetDocument?: Document;
  // The one in the logs folder when left out; `null` writes no trail.
  readonly trailWriter?: FreezeTrailWriter | null;
}

interface PerformanceObserverLike {
  readonly disconnect: () => void;
  readonly observe: (options: PerformanceObserverInit) => void;
}

const FREEZE_TRAIL_FILE_NAME = 'freeze-trail.jsonl';
const HISTORY_CAPACITY = 500;
const STATUS_BAR_CLASS = 'advanced-debug-mode-freeze-status';

/**
 * Watches the renderer for freezes: frames (`long-animation-frame`) or tasks (`longtask`, where frames are not reported)
 * longer than the threshold. Shows a status bar readout, keeps a history, and on desktop appends each freeze to a trail.
 *
 * A hidden window renders no frames, and since Chromium 151 it reports no `longtask` either. So on desktop its freezes
 * come from a heartbeat that runs only while the window is hidden. A `longtask` is observed only where frames are not
 * reported: beside them it would count a freeze twice.
 *
 * Chromium names the script behind a frame only for code whose source URL it reports, and it drops the entries of code
 * loaded as `plugin:<id>`, which is every plugin's code. So a freeze is attributed to Obsidian or to a script URL where
 * Chromium says so, the rest is `Not attributed`, and the last command is kept beside it as context.
 */
export class FreezeMonitorComponent extends MonkeyAroundComponent implements FreezeProfilerHost {
  private readonly addStatusBarItem: () => HTMLElement;
  private readonly app: App;
  private readonly commandActivityTracker: CommandActivityTracker;
  private readonly createFreezeProfiler: ((host: FreezeProfilerHost) => FreezeProfilerComponent) | null;
  // Built once and added again on each load, so its records, its window and its notice cooldown outlive a reload.
  private freezeProfiler: FreezeProfilerComponent | null = null;
  private readonly getProcessorTimeInMilliseconds: (() => number) | null;
  private readonly history = new FreezeHistory(HISTORY_CAPACITY);
  private isTrailFailureLogged = false;
  private readonly logsComponent: LogsComponent;
  private readonly now: () => number;
  private observedEntryTypes: readonly FreezeEntryType[] = [];
  private readonly performanceNow: () => number;
  private readonly performanceObserverApi: null | PerformanceObserverApi;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  private statusBarItem: HTMLElement | null = null;
  private readonly targetDocument: Document;
  private trailWriter: FreezeTrailWriter | null | undefined;

  public constructor(params: FreezeMonitorComponentConstructorParams) {
    super();
    this.addStatusBarItem = params.addStatusBarItem;
    this.app = params.app;
    this.createFreezeProfiler = params.createFreezeProfiler ?? null;
    this.getProcessorTimeInMilliseconds = params.getProcessorTimeInMilliseconds === undefined ? createProcessorTimeReader() : params.getProcessorTimeInMilliseconds;
    this.logsComponent = params.logsComponent;
    this.now = params.now ?? ((): number => Date.now());
    this.performanceNow = params.performanceNow ?? ((): number => performance.now());
    this.performanceObserverApi = params.performanceObserverApi ?? getBrowserPerformanceObserverApi();
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- The entries are the main window's, so its visibility decides when the heartbeat runs.
    this.targetDocument = params.targetDocument ?? window.document;
    this.trailWriter = params.trailWriter;
    this.commandActivityTracker = new CommandActivityTracker(this.now);
  }

  /**
   * Appends a line to the freeze trail, while the logs are kept.
   *
   * @param line - The line, with its line break.
   */
  public appendTrailLine(line: string): void {
    if (!this.pluginSettingsComponent.settings.shouldKeepLogs) {
      return;
    }

    const trailWriter = this.getTrailWriter();
    if (!trailWriter) {
      return;
    }

    try {
      trailWriter.append(line);
    } catch (error) {
      if (!this.isTrailFailureLogged) {
        this.isTrailFailureLogged = true;
        console.error('Could not write the freeze trail', { error, trailFilePath: trailWriter.getFilePath() });
      }
    }
  }

  /**
   * What was running: the last command and whether it still runs, or an empty string.
   *
   * @returns The text.
   */
  public getActivity(): string {
    return this.commandActivityTracker.getActivity();
  }

  /**
   * The freeze profiler, while it runs as part of the monitor.
   *
   * @returns The profiler, or `null`.
   */
  public getFreezeProfiler(): FreezeProfilerComponent | null {
    return this.freezeProfiler?._loaded ? this.freezeProfiler : null;
  }

  public getHistory(): readonly FreezeRecord[] {
    return this.history.getRecords();
  }

  /**
   * What the freezes come from, none when the monitor is off or the runtime reports neither entry type (iOS). The
   * heartbeat counts only while the window is hidden.
   *
   * @returns The types.
   */
  public getObservedEntryTypes(): readonly FreezeEntryType[] {
    return this.observedEntryTypes;
  }

  public getPluginName(pluginId: string): null | string {
    return this.app.plugins.manifests[pluginId]?.name ?? null;
  }

  /**
   * The freeze trail's path, or `null` where none is written: off the desktop app, or with the logs off.
   *
   * @returns The path, or `null`.
   */
  public getTrailFilePath(): null | string {
    return this.pluginSettingsComponent.settings.shouldKeepLogs ? this.getTrailWriter()?.getFilePath() ?? null : null;
  }

  public override onload(): void {
    registerAsyncEvent(
      this,
      this.pluginSettingsComponent.on('loadSettings', async (_loadedState, isInitialLoad) => {
        if (isInitialLoad) {
          return;
        }

        await this.reload();
      })
    );

    registerAsyncEvent(
      this,
      this.pluginSettingsComponent.on('saveSettings', async () => {
        await this.reload();
      })
    );

    if (!this.pluginSettingsComponent.settings.shouldMonitorFreezes) {
      return;
    }

    this.startObserving();
    this.registerMethodPatch({
      $object: this.app.commands,
      methodName: 'executeCommand',
      patchHandler: ({ originalArguments: [command, ...rest], originalMethodBound }) => originalMethodBound(this.commandActivityTracker.wrapCommand(command), ...rest)
    });

    const statusBarItem = this.addStatusBarItem();
    statusBarItem.addClass(STATUS_BAR_CLASS);
    statusBarItem.setAttribute('aria-label', 'Freeze history');
    this.registerDomEvent(statusBarItem, 'click', () => {
      this.openHistory();
    });
    this.statusBarItem = statusBarItem;
    this.register(() => {
      statusBarItem.remove();
      this.statusBarItem = null;
    });
    this.updateStatusBar();

    if (!(this.createFreezeProfiler && this.pluginSettingsComponent.settings.shouldProfileFreezes)) {
      return;
    }

    this.freezeProfiler ??= this.createFreezeProfiler(this);
    this.addChild(this.freezeProfiler);
  }

  public openHistory(): void {
    new FreezeHistoryModal({ app: this.app, freezeMonitorComponent: this }).open();
  }

  private createDesktopTrailWriter(): FreezeTrailWriter | null {
    const { logsComponent } = this;
    const filePath = logsComponent.getFilePath(LogSubfolder.Freezes, FREEZE_TRAIL_FILE_NAME);
    if (filePath === null) {
      return null;
    }

    return {
      append(line: string): void {
        logsComponent.append(LogSubfolder.Freezes, FREEZE_TRAIL_FILE_NAME, line);
      },
      getFilePath: (): string => filePath
    };
  }

  private getTrailWriter(): FreezeTrailWriter | null {
    // `undefined` is "not built yet"; `null` is "no trail", which a test or mobile sets.
    if (this.trailWriter === undefined) {
      this.trailWriter = this.createDesktopTrailWriter();
    }
    return this.trailWriter;
  }

  private onEntries(entries: readonly ObservedPerformanceEntry[], entryType: FreezeEntryType): void {
    const thresholdInMilliseconds = this.pluginSettingsComponent.settings.freezeThresholdInMilliseconds;
    const context = { activity: this.getActivity(), timeOrigin: this.now() - this.performanceNow() };
    for (const entry of entries) {
      if (entry.duration < thresholdInMilliseconds) {
        continue;
      }

      const record = entryType === FreezeEntryType.LongAnimationFrame
        ? buildFreezeRecordFromLongAnimationFrame({
          blockingDuration: entry.blockingDuration ?? 0,
          duration: entry.duration,
          scripts: entry.scripts ?? [],
          startTime: entry.startTime
        }, context)
        : buildUnattributedFreezeRecord(entry, { ...context, entryType });
      this.history.add(record);
      this.appendTrailLine(formatFreezeTrailLine(record, (pluginId) => this.getPluginName(pluginId)));
    }

    this.updateStatusBar();
  }

  private async reload(): Promise<void> {
    this.unload();
    await this.loadWithPromises();
  }

  private startObserving(): void {
    const api = this.performanceObserverApi;
    if (!api) {
      return;
    }

    const entryType = [FreezeEntryType.LongAnimationFrame, FreezeEntryType.LongTask].find((type) => api.supportedEntryTypes.includes(type));
    if (!entryType) {
      return;
    }

    const observer = api.create((entries) => {
      this.onEntries(entries, entryType);
    });
    observer.observe({ type: entryType });
    this.register(() => {
      observer.disconnect();
    });

    const entryTypes = [entryType];
    // Not beside `longtask`: a Chromium that old reports it for a hidden window too, so a freeze would count twice.
    if (this.getProcessorTimeInMilliseconds && entryType === FreezeEntryType.LongAnimationFrame) {
      this.addChild(
        new HiddenWindowHeartbeatComponent({
          getProcessorTimeInMilliseconds: this.getProcessorTimeInMilliseconds,
          onBlocked: (stretch): void => {
            this.onEntries([stretch], FreezeEntryType.Heartbeat);
          },
          performanceNow: this.performanceNow,
          targetDocument: this.targetDocument
        })
      );
      entryTypes.push(FreezeEntryType.Heartbeat);
    }

    this.observedEntryTypes = entryTypes;
    this.register(() => {
      this.observedEntryTypes = [];
    });
  }

  private updateStatusBar(): void {
    this.statusBarItem?.setText(formatFreezeStatusBarText(this.history.getRecords()));
  }
}

// Read off `window`: a browser global, which the Node.js version rules would otherwise take for Node's own.
function getBrowserPerformanceObserverApi(): null | PerformanceObserverApi {
  if (!('PerformanceObserver' in window)) {
    return null;
  }

  // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Plugins run in the main window, so its frames are the ones to watch.
  const BrowserPerformanceObserver = window.PerformanceObserver;
  return {
    create: (callback) =>
      new BrowserPerformanceObserver((list) => {
        callback(list.getEntries());
      }),
    supportedEntryTypes: BrowserPerformanceObserver.supportedEntryTypes
  };
}
