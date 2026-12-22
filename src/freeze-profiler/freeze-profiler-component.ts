import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App } from 'obsidian';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { Platform } from 'obsidian';

import type { CpuProfile } from '../cpu-profile/cpu-profile.ts';
import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  BlockedTimeTotal,
  BlockedTimeTotals,
  FreezeProfileRecord
} from './freeze-blame.ts';
import type { ProfileSegment } from './rolling-cpu-profiler.ts';

import { getCpuProfileFileName } from '../cpu-profile/cpu-profile.ts';
import { getDiagnosticsFolder } from '../diagnostics/diagnostics-folder.ts';
import { getWindowDebugger } from '../diagnostics/renderer-debugger.ts';
import {
  BlockedNoticeLog,
  BlockedTimeWindow,
  formatFreezeProfileReport,
  formatFreezeProfileTrailLine,
  NoticeCooldown
} from './freeze-blame.ts';
import { FreezeProfileModal } from './freeze-profile-modal.ts';
import { analyzeFreezeSegment } from './freeze-profile.ts';
import { RollingCpuProfiler } from './rolling-cpu-profiler.ts';

/**
 * What the freeze profiler needs of the freeze monitor: the trail it writes into and the last command.
 */
export interface FreezeProfilerHost {
  readonly appendTrailLine: (line: string) => void;
  readonly getActivity: () => string;
}

/**
 * The profiler's own cost so far.
 */
export interface FreezeProfilerOverhead {
  // The time the window spent on the profiler's own work, without the sampling.
  readonly ownTimeInMilliseconds: number;
  readonly recordedInMilliseconds: number;
  readonly segmentCount: number;
  // The time between segments, which none of them holds.
  readonly unrecordedInMilliseconds: number;
  // The time the profiler waited for the window to finish other code. It costs nothing.
  readonly waitInMilliseconds: number;
}

/**
 * Saves the profile of a segment that held freezes. Desktop only: mobile has no Node.js `fs`.
 */
export interface FreezeProfileWriter {
  // Writes the profile and returns the path it was written to.
  readonly write: (fileName: string, profile: CpuProfile) => string;
}

interface FreezeProfilerComponentConstructorParams {
  readonly app: App;
  // The main window's debugger unless a test passes its own; `null` where there is none.
  readonly getDebugger?: () => null | RendererDebugger;
  readonly host: FreezeProfilerHost;
  // `Date.now()` unless a test passes its own clock.
  readonly now?: () => number;
  // `performance.now()` unless a test passes its own clock.
  readonly performanceNow?: () => number;
  readonly pluginId: string;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // `navigator.clipboard.writeText` unless a test passes its own.
  readonly writeClipboard?: (text: string) => Promise<void>;
  // Built from Node.js on desktop when left out; `null` saves nothing.
  readonly writer?: FreezeProfileWriter | null;
}

interface OpenBlockedNotice {
  readonly linesEl: HTMLElement;
  readonly log: BlockedNoticeLog;
}

const MILLISECONDS_IN_SECOND = 1000;
const MILLISECONDS_IN_MINUTE = 60_000;
// The records kept for the details and the report.
const RECORD_CAPACITY = 50;
// A coarse interval keeps the cost down; a freeze worth naming is hundreds of samples long even so.
const SAMPLING_INTERVAL_IN_MICROSECONDS = 5000;
// At most one saved profile per this while: a freeze that comes and goes would otherwise fill the disk.
const SAVE_INTERVAL_IN_MILLISECONDS = 300_000;
const SEGMENT_DURATION_IN_MILLISECONDS = 10_000;
// Many short freezes count together over this window.
const WINDOW_IN_MILLISECONDS = 60_000;

/**
 * Runs a sampling CPU profile all the time, in short segments, while the freeze monitor is on. Each segment that holds
 * freezes is charged to the plugins whose code ran, written to the freeze trail at once, and kept for the details. When
 * one culprit has blocked the window for long enough over the last minute, a notice names it, at most once per cooldown.
 * There is one notice: while it is open, each later culprit is added to it. It never disables anything.
 */
export class FreezeProfilerComponent extends ComponentEx {
  private readonly app: App;
  private readonly blockedTimeWindow = new BlockedTimeWindow(WINDOW_IN_MILLISECONDS);
  private readonly getDebugger: () => null | RendererDebugger;
  private readonly host: FreezeProfilerHost;
  private isFailureLogged = false;
  private lastSaveTimestamp = -Infinity;
  private readonly noticeCooldown: NoticeCooldown;
  private readonly now: () => number;
  // The notice on screen, or `null` once it is closed.
  private openNotice: null | OpenBlockedNotice = null;
  private overhead: FreezeProfilerOverhead = {
    ownTimeInMilliseconds: 0,
    recordedInMilliseconds: 0,
    segmentCount: 0,
    unrecordedInMilliseconds: 0,
    waitInMilliseconds: 0
  };

  private readonly performanceNow: () => number;
  private readonly pluginId: string;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  private profiler: null | RollingCpuProfiler = null;
  private readonly records: FreezeProfileRecord[] = [];
  private readonly writeClipboard: (text: string) => Promise<void>;
  private writer: FreezeProfileWriter | null | undefined;

  public constructor(params: FreezeProfilerComponentConstructorParams) {
    super();
    this.app = params.app;
    this.getDebugger = params.getDebugger ?? ((): null | RendererDebugger => getWindowDebugger(window));
    this.host = params.host;
    this.now = params.now ?? ((): number => Date.now());
    this.performanceNow = params.performanceNow ?? ((): number => performance.now());
    this.pluginId = params.pluginId;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.writeClipboard = params.writeClipboard ?? ((text: string): Promise<void> => activeWindow.navigator.clipboard.writeText(text));
    this.writer = params.writer;
    this.noticeCooldown = new NoticeCooldown(() => this.pluginSettingsComponent.settings.freezeNoticeCooldownInMinutes * MILLISECONDS_IN_MINUTE);
  }

  /**
   * Copies the report to the clipboard.
   */
  public async copyReport(): Promise<void> {
    await this.writeClipboard(this.getReport());
    this.pluginNoticeComponent.showNotice('The freeze report is copied to the clipboard.');
  }

  public getOverhead(): FreezeProfilerOverhead {
    return this.overhead;
  }

  public getPluginName(pluginId: string): null | string {
    return this.app.plugins.manifests[pluginId]?.name ?? null;
  }

  public getRecords(): readonly FreezeProfileRecord[] {
    return [...this.records];
  }

  public getTotals(): BlockedTimeTotals {
    return this.blockedTimeWindow.getTotals(this.now());
  }

  public getWindowInMilliseconds(): number {
    return WINDOW_IN_MILLISECONDS;
  }

  /**
   * Whether the profiler is recording: it is on, and the window has a debugger.
   */
  public isRunning(): boolean {
    return this.profiler !== null;
  }

  public override onload(): void {
    const cdp = this.getDebugger();
    if (!cdp) {
      return;
    }

    this.profiler ??= new RollingCpuProfiler({
      debugger: cdp,
      now: this.now,
      onError: (error): void => {
        this.onProfilerError(error);
      },
      onSegment: (segment): void => {
        this.onSegment(segment);
      },
      performanceNow: this.performanceNow,
      samplingIntervalInMicroseconds: SAMPLING_INTERVAL_IN_MICROSECONDS,
      segmentDurationInMilliseconds: SEGMENT_DURATION_IN_MILLISECONDS
    });
    const profiler = this.profiler;
    invokeAsyncSafely(() => profiler.start());
    this.register(() => {
      invokeAsyncSafely(() => profiler.stop());
    });
  }

  public openDetails(): void {
    new FreezeProfileModal({ app: this.app, freezeProfilerComponent: this }).open();
  }

  private createDesktopWriter(): FreezeProfileWriter | null {
    if (!Platform.isDesktop) {
      return null;
    }

    // The Node.js built-ins are loaded here, behind the desktop guard, so that no module reaches them through a static import.
    // They take `require()`, not `import()`: esbuild leaves a dynamic `import()` of an external module native, and the renderer cannot resolve a `node:` URL.
    /* eslint-disable import-x/no-nodejs-modules, @typescript-eslint/no-require-imports, unicorn/prefer-module -- Guarded by Platform.isDesktop, which import-x cannot see and obsidianmd/no-nodejs-modules does; `require()` is the form that loads in the bundle. */
    const fs = require('node:fs') as typeof import('node:fs');
    const os = require('node:os') as typeof import('node:os');
    const path = require('node:path') as typeof import('node:path');
    /* eslint-enable import-x/no-nodejs-modules, @typescript-eslint/no-require-imports, unicorn/prefer-module -- Back on after the desktop-guarded loads. */
    const { app, pluginSettingsComponent } = this;
    return {
      write(fileName: string, profile: CpuProfile): string {
        const folder = getDiagnosticsFolder({
          configuredFolder: pluginSettingsComponent.settings.memoryDiagnosticsFolder,
          joinPath: path.join,
          systemTemporaryFolder: os.tmpdir(),
          vaultName: app.vault.getName()
        });
        fs.mkdirSync(folder, { recursive: true });
        const filePath = path.join(folder, fileName);
        fs.writeFileSync(filePath, JSON.stringify(profile));
        return filePath;
      }
    };
  }

  private getReport(): string {
    return formatFreezeProfileReport(this.getTotals(), WINDOW_IN_MILLISECONDS, this.records, (pluginId) => this.getPluginName(pluginId));
  }

  private getWriter(): FreezeProfileWriter | null {
    // `undefined` is "not built yet"; `null` is "save nothing", which a test or mobile sets.
    if (this.writer === undefined) {
      this.writer = this.createDesktopWriter();
    }
    return this.writer;
  }

  private maybeShowNotice(): void {
    const settings = this.pluginSettingsComponent.settings;
    const top = this.getTotals().culprits[0];
    if (!top || top.timeInMilliseconds < settings.freezeNoticeBlockedSeconds * MILLISECONDS_IN_SECOND || !this.noticeCooldown.tryTake(top.culprit, this.now())) {
      return;
    }

    this.showBlockedNotice(top);
  }

  private onProfilerError(error: unknown): void {
    this.profiler = null;
    if (this.isFailureLogged) {
      return;
    }

    this.isFailureLogged = true;
    console.error('The freeze profiler stopped', { error });
  }

  private onSegment(segment: ProfileSegment): void {
    const startedAt = this.performanceNow();
    const analysis = analyzeFreezeSegment(segment.profile, {
      ownPluginId: this.pluginId,
      thresholdInMilliseconds: this.pluginSettingsComponent.settings.freezeThresholdInMilliseconds
    });

    let profileFilePath: null | string = null;
    if (analysis.freezes.length > 0 && this.now() - this.lastSaveTimestamp >= SAVE_INTERVAL_IN_MILLISECONDS) {
      profileFilePath = this.save(segment);
    }

    const ownTimeInMilliseconds = segment.ownTimeInMilliseconds + this.performanceNow() - startedAt;
    this.overhead = {
      ownTimeInMilliseconds: this.overhead.ownTimeInMilliseconds + ownTimeInMilliseconds,
      recordedInMilliseconds: this.overhead.recordedInMilliseconds + analysis.durationInMilliseconds,
      segmentCount: this.overhead.segmentCount + 1,
      unrecordedInMilliseconds: this.overhead.unrecordedInMilliseconds + segment.unrecordedGapInMilliseconds,
      waitInMilliseconds: this.overhead.waitInMilliseconds + segment.waitInMilliseconds
    };

    if (analysis.freezes.length === 0) {
      return;
    }

    const record: FreezeProfileRecord = {
      activity: this.host.getActivity(),
      analysis,
      ownTimeInMilliseconds,
      profileFilePath,
      timestamp: segment.timestamp,
      unrecordedGapInMilliseconds: segment.unrecordedGapInMilliseconds,
      waitInMilliseconds: segment.waitInMilliseconds
    };
    this.records.push(record);
    if (this.records.length > RECORD_CAPACITY) {
      this.records.shift();
    }
    this.blockedTimeWindow.add(segment.timestamp, analysis);
    this.host.appendTrailLine(formatFreezeProfileTrailLine(record, (pluginId) => this.getPluginName(pluginId)));
    if (this._loaded) {
      this.maybeShowNotice();
    }
  }

  private renderOpenNotice({ linesEl, log }: OpenBlockedNotice): void {
    linesEl.empty();
    for (const text of log.getLines(WINDOW_IN_MILLISECONDS, (pluginId) => this.getPluginName(pluginId))) {
      linesEl.createDiv({ text });
    }
  }

  private save(segment: ProfileSegment): null | string {
    const writer = this.getWriter();
    if (!writer) {
      return null;
    }

    try {
      const filePath = writer.write(getCpuProfileFileName(segment.timestamp).replace(/^cpu-profile-/, 'freeze-profile-'), segment.profile);
      this.lastSaveTimestamp = this.now();
      return filePath;
    } catch (error) {
      console.error('Could not save the freeze profile', { error });
      return null;
    }
  }

  private showBlockedNotice(top: BlockedTimeTotal): void {
    if (this.openNotice) {
      this.openNotice.log.add(top, this.now());
      this.renderOpenNotice(this.openNotice);
      return;
    }

    const openNotice: OpenBlockedNotice = { linesEl: createDiv(), log: new BlockedNoticeLog() };
    openNotice.log.add(top, this.now());
    this.renderOpenNotice(openNotice);
    this.openNotice = openNotice;
    this.pluginNoticeComponent.showNotice(
      createFragment((f) => {
        f.append(openNotice.linesEl);
        f.createEl('button', { text: 'Details' }, (button) => {
          button.addEventListener('click', () => {
            this.openDetails();
          });
        });
        f.createEl('button', { text: 'Copy report' }, (button) => {
          button.addEventListener('click', () => {
            invokeAsyncSafely(() => this.copyReport());
          });
        });
      }),
      {
        onHide: () => {
          this.openNotice = null;
        },
        // Kept until closed: the user may be away while the window is blocked.
        shouldHideOnClick: false
      }
    );
  }
}
