import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  App,
  Notice
} from 'obsidian';

import {
  AUTO_HIDE_NOTICE_DURATION_IN_MILLISECONDS,
  setNoticeAutoHide
} from '@mnaoumov/obsidian-lib/auto-hide-notice';
import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { PluginNoticeMode } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';

import type { CpuProfile } from '../cpu-profile/cpu-profile.ts';
import type { LogsComponent } from '../diagnostics/logs-component.ts';
import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  BlockedTimeTotal,
  BlockedTimeTotals,
  FreezeProfileRecord
} from './freeze-blame.ts';
import type { FreezeSegmentAnalysis } from './freeze-profile.ts';
import type { ProfileSegment } from './rolling-cpu-profiler.ts';

import { getCpuProfileFileName } from '../cpu-profile/cpu-profile.ts';
import { LogSubfolder } from '../diagnostics/logs.ts';
import { getWindowDebugger } from '../diagnostics/renderer-debugger.ts';
import {
  BlockedNoticeLog,
  BlockedTimeWindow,
  formatFreezeProfileReport,
  formatFreezeProfileTrailLine,
  getFreezeReportFileName,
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
 * Saves the profile of a segment that held freezes, and the report of a notice. Each gives the path it wrote to, or
 * `null` off the desktop app: mobile has no Node.js `fs`.
 */
export interface FreezeProfileWriter {
  readonly write: (fileName: string, profile: CpuProfile) => null | string;
  readonly writeReport: (fileName: string, report: string) => null | string;
}

interface FreezeProfilerComponentConstructorParams {
  readonly app: App;
  // The main window's debugger unless a test passes its own; `null` where there is none.
  readonly getDebugger?: () => null | RendererDebugger;
  readonly host: FreezeProfilerHost;
  readonly logsComponent: LogsComponent;
  // `Date.now()` unless a test passes its own clock.
  readonly now?: () => number;
  // `performance.now()` unless a test passes its own clock.
  readonly performanceNow?: () => number;
  readonly pluginId: string;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // `navigator.clipboard.writeText` unless a test passes its own.
  readonly writeClipboard?: (text: string) => Promise<void>;
  // The logs folder when left out; `null` saves nothing.
  readonly writer?: FreezeProfileWriter | null;
}

interface FreezeProfilerComponentShowBlockedNoticeParams {
  // The end of the window the totals are about.
  readonly timestamp: number;
  readonly top: BlockedTimeTotal;
  readonly totals: BlockedTimeTotals;
}

interface OpenBlockedNotice {
  readonly linesEl: HTMLElement;
  readonly log: BlockedNoticeLog;
  readonly notice: Notice;
  readonly reportFileName: string;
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
 * There is one notice: it hides by itself, and while it is open, each later culprit is added to it and starts its time
 * again. What the notices said stays in the details. The notice's report is saved as a file, one per notice, rewritten as
 * culprits are added. It never disables anything.
 */
export class FreezeProfilerComponent extends ComponentEx {
  private readonly app: App;
  private readonly blockedTimeWindow = new BlockedTimeWindow(WINDOW_IN_MILLISECONDS);
  private readonly getDebugger: () => null | RendererDebugger;
  private readonly host: FreezeProfilerHost;
  private isFailureLogged = false;
  private lastSaveTimestamp = -Infinity;
  private readonly logsComponent: LogsComponent;
  private readonly noticeCooldown: NoticeCooldown;
  // What every notice so far said, for the details: a notice hides by itself, so it can go unread.
  private readonly noticeHistory = new BlockedNoticeLog();
  private readonly now: () => number;
  // The notice on screen, or `null` once it is hidden.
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
  private readonly writer: FreezeProfileWriter | null;

  public constructor(params: FreezeProfilerComponentConstructorParams) {
    super();
    this.app = params.app;
    this.getDebugger = params.getDebugger ?? ((): null | RendererDebugger => getWindowDebugger(window));
    this.host = params.host;
    this.logsComponent = params.logsComponent;
    this.now = params.now ?? ((): number => Date.now());
    this.performanceNow = params.performanceNow ?? ((): number => performance.now());
    this.pluginId = params.pluginId;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.writeClipboard = params.writeClipboard ?? ((text: string): Promise<void> => activeWindow.navigator.clipboard.writeText(text));
    this.writer = params.writer === undefined
      ? {
        write: (fileName, profile): null | string => this.logsComponent.write(LogSubfolder.Freezes, fileName, JSON.stringify(profile)),
        writeReport: (fileName, report): null | string => this.logsComponent.write(LogSubfolder.Reports, fileName, report)
      }
      : params.writer;
    this.noticeCooldown = new NoticeCooldown(() => this.pluginSettingsComponent.settings.freezeNoticeCooldownInMinutes * MILLISECONDS_IN_MINUTE);
  }

  /**
   * Copies the report to the clipboard.
   */
  public async copyReport(): Promise<void> {
    await this.writeClipboard(this.getReport(this.getTotals()));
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

  /**
   * How long the current segment is to last, when that is longer than usual: with DevTools open, starting a segment blocks
   * the window, so segments are stretched to keep that rare.
   *
   * @returns The duration in milliseconds, or `null` for the usual one.
   */
  public getStretchedSegmentDuration(): null | number {
    const duration = this.profiler?.getCurrentSegmentDuration() ?? SEGMENT_DURATION_IN_MILLISECONDS;
    return duration > SEGMENT_DURATION_IN_MILLISECONDS ? duration : null;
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

  /**
   * Renders what the notices so far said, a line per culprit, the latest first. Renders nothing before the first notice.
   *
   * @param containerEl - The element the lines go in.
   */
  public renderNoticeHistory(containerEl: HTMLElement): void {
    this.renderLines(containerEl, this.noticeHistory);
  }

  private getReport(totals: BlockedTimeTotals): string {
    return formatFreezeProfileReport(totals, WINDOW_IN_MILLISECONDS, this.records, (pluginId) => this.getPluginName(pluginId));
  }

  private maybeShowNotice(timestamp: number): void {
    const settings = this.pluginSettingsComponent.settings;
    const totals = this.blockedTimeWindow.getTotals(timestamp);
    const top = totals.culprits[0];
    if (!top || top.timeInMilliseconds < settings.freezeNoticeBlockedSeconds * MILLISECONDS_IN_SECOND || !this.noticeCooldown.tryTake(top.culprit, timestamp)) {
      return;
    }

    this.showBlockedNotice({ timestamp, top, totals });
  }

  // A stretched segment can be longer than the window, so the notice is decided as if the segment had ended every usual
  // duration: a freeze early in it would otherwise be named by no notice.
  private maybeShowNotices(segmentTimestamp: number, { freezes }: FreezeSegmentAnalysis): void {
    const now = this.now();
    let timestamp = segmentTimestamp;
    for (;;) {
      timestamp += SEGMENT_DURATION_IN_MILLISECONDS;
      // No segment ends within a freeze.
      for (const freeze of freezes) {
        const startedAt = segmentTimestamp + freeze.startOffsetInMilliseconds;
        if (startedAt <= timestamp) {
          timestamp = Math.max(timestamp, startedAt + freeze.durationInMilliseconds);
        }
      }
      // What is left is at most one usual segment and its delay.
      if (timestamp > now - SEGMENT_DURATION_IN_MILLISECONDS) {
        break;
      }
      this.maybeShowNotice(timestamp);
    }
    this.maybeShowNotice(now);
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
      hadKeepAlive: segment.hadKeepAlive,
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
      this.maybeShowNotices(segment.timestamp, analysis);
    }
  }

  private renderLines(containerEl: HTMLElement, log: BlockedNoticeLog): void {
    log.renderLines(containerEl, WINDOW_IN_MILLISECONDS, (pluginId) => this.getPluginName(pluginId));
  }

  private save(segment: ProfileSegment): null | string {
    if (!this.writer || !this.pluginSettingsComponent.settings.shouldKeepLogs) {
      return null;
    }

    try {
      const filePath = this.writer.write(getCpuProfileFileName(segment.timestamp).replace(/^cpu-profile-/, 'freeze-profile-'), segment.profile);
      this.lastSaveTimestamp = this.now();
      return filePath;
    } catch (error) {
      console.error('Could not save the freeze profile', { error });
      return null;
    }
  }

  private saveReport(fileName: string, totals: BlockedTimeTotals): null | string {
    if (!this.writer || !this.pluginSettingsComponent.settings.shouldKeepLogs) {
      return null;
    }

    try {
      return this.writer.writeReport(fileName, `${this.getReport(totals)}\n`);
    } catch (error) {
      console.error('Could not save the freeze report', { error });
      return null;
    }
  }

  private showBlockedNotice({ timestamp, top, totals }: FreezeProfilerComponentShowBlockedNoticeParams): void {
    this.noticeHistory.add(top, timestamp);
    if (this.openNotice) {
      this.openNotice.log.add(top, timestamp);
      this.renderLines(this.openNotice.linesEl, this.openNotice.log);
      this.saveReport(this.openNotice.reportFileName, totals);
      // The added line gets the whole time, however little the notice had left.
      setNoticeAutoHide(this.openNotice.notice, AUTO_HIDE_NOTICE_DURATION_IN_MILLISECONDS);
      return;
    }

    const linesEl = createDiv();
    const log = new BlockedNoticeLog();
    const reportFileName = getFreezeReportFileName(this.now());
    log.add(top, timestamp);
    this.renderLines(linesEl, log);
    const reportFilePath = this.saveReport(reportFileName, totals);
    const notice = this.pluginNoticeComponent.showNotice(
      createFragment((f) => {
        f.append(linesEl);
      }),
      {
        // None of them hides the notice, so the others stay in reach.
        buttons: [
          {
            onClick: (): void => {
              this.openDetails();
            },
            shouldHideNotice: false,
            text: 'Details'
          },
          ...(reportFilePath === null ? [] : [{
            onClick: (): Promise<void> => this.logsComponent.openFile(reportFilePath),
            shouldHideNotice: false,
            text: 'Open report'
          }]),
          {
            onClick: (): Promise<void> => this.copyReport(),
            shouldHideNotice: false,
            text: 'Copy report'
          }
        ],
        // No other notice of the plugin replaces it.
        mode: PluginNoticeMode.Separate,
        onHide: () => {
          this.openNotice = null;
        }
      }
    );
    this.openNotice = { linesEl, log, notice, reportFileName };
  }
}
