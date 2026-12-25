import type { App } from 'obsidian';

import { registerAsyncEvent } from '@mnaoumov/obsidian-lib/components/async-events-component';
import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';
import { Platform } from 'obsidian';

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
import { getDiagnosticsFolder } from '../diagnostics/diagnostics-folder.ts';
import { FreezeHistoryModal } from './freeze-history-modal.ts';
import {
  buildFreezeRecordFromLongAnimationFrame,
  buildFreezeRecordFromLongTask,
  formatFreezeStatusBarText,
  formatFreezeTrailLine,
  FreezeEntryType,
  FreezeHistory,
  VisibilityHistory
} from './freeze-monitor.ts';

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
  // `Date.now()` unless a test passes its own clock.
  readonly now?: () => number;
  // `performance.now()` unless a test passes its own clock.
  readonly performanceNow?: () => number;
  // The browser's `PerformanceObserver` unless a test passes its own.
  readonly performanceObserverApi?: PerformanceObserverApi;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // The main window's document unless a test passes its own.
  readonly targetDocument?: Document;
  // Built from Node.js on desktop when left out; `null` writes no trail.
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
 * A hidden window renders no frames, so Chromium reports a freeze that starts there as a `longtask` only, while one that
 * starts in a visible window gives both entries. So where both types are reported, both are observed, and a `longtask`
 * counts only when it started while the window was hidden, so no freeze is counted twice. Chromium 156 reports nothing
 * for a hidden window, so there only the freeze profiler sees such a freeze.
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
  private readonly history = new FreezeHistory(HISTORY_CAPACITY);
  private isTrailFailureLogged = false;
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
    this.now = params.now ?? ((): number => Date.now());
    this.performanceNow = params.performanceNow ?? ((): number => performance.now());
    this.performanceObserverApi = params.performanceObserverApi ?? getBrowserPerformanceObserverApi();
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- The entries are the main window's, so its visibility decides what is reported.
    this.targetDocument = params.targetDocument ?? window.document;
    this.trailWriter = params.trailWriter;
    this.commandActivityTracker = new CommandActivityTracker(this.now);
  }

  /**
   * Appends a line to the freeze trail, when the trail is on.
   *
   * @param line - The line, with its line break.
   */
  public appendTrailLine(line: string): void {
    if (!this.pluginSettingsComponent.settings.shouldWriteFreezeTrail) {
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
   * The entry types being observed, none when the monitor is off or the runtime reports neither (iOS). With both,
   * `longtask` counts only while the window is hidden.
   *
   * @returns The types.
   */
  public getObservedEntryTypes(): readonly FreezeEntryType[] {
    return this.observedEntryTypes;
  }

  public getPluginName(pluginId: string): null | string {
    return this.app.plugins.manifests[pluginId]?.name ?? null;
  }

  public getTrailFilePath(): null | string {
    return this.getTrailWriter()?.getFilePath() ?? null;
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
    function getFolder(): string {
      return getDiagnosticsFolder({
        configuredFolder: pluginSettingsComponent.settings.memoryDiagnosticsFolder,
        joinPath: path.join,
        systemTemporaryFolder: os.tmpdir(),
        vaultName: app.vault.getName()
      });
    }
    function getFilePath(): string {
      return path.join(getFolder(), FREEZE_TRAIL_FILE_NAME);
    }
    return {
      append(line: string): void {
        fs.mkdirSync(getFolder(), { recursive: true });
        // Synchronous, like the memory trail: a freeze that ends in a crash still leaves its line on disk.
        fs.appendFileSync(getFilePath(), line);
      },
      getFilePath
    };
  }

  private getTrailWriter(): FreezeTrailWriter | null {
    // `undefined` is "not built yet"; `null` is "no trail", which a test or mobile sets.
    if (this.trailWriter === undefined) {
      this.trailWriter = this.createDesktopTrailWriter();
    }
    return this.trailWriter;
  }

  private onEntries(entries: readonly ObservedPerformanceEntry[], entryType: FreezeEntryType, shouldCount: (entry: ObservedPerformanceEntry) => boolean): void {
    const thresholdInMilliseconds = this.pluginSettingsComponent.settings.freezeThresholdInMilliseconds;
    const context = { activity: this.getActivity(), timeOrigin: this.now() - this.performanceNow() };
    for (const entry of entries) {
      if (entry.duration < thresholdInMilliseconds || !shouldCount(entry)) {
        continue;
      }

      const record = entryType === FreezeEntryType.LongAnimationFrame
        ? buildFreezeRecordFromLongAnimationFrame({
          blockingDuration: entry.blockingDuration ?? 0,
          duration: entry.duration,
          scripts: entry.scripts ?? [],
          startTime: entry.startTime
        }, context)
        : buildFreezeRecordFromLongTask(entry, context);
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

    const entryTypes = [FreezeEntryType.LongAnimationFrame, FreezeEntryType.LongTask].filter((type) => api.supportedEntryTypes.includes(type));
    const visibilityHistory = new VisibilityHistory(this.targetDocument.hidden);
    this.registerDomEvent(this.targetDocument, 'visibilitychange', () => {
      visibilityHistory.add(this.performanceNow(), this.targetDocument.hidden);
    });

    for (const entryType of entryTypes) {
      const isCoveredByFrames = entryType === FreezeEntryType.LongTask && entryTypes.includes(FreezeEntryType.LongAnimationFrame);
      const observer = api.create((entries) => {
        this.onEntries(entries, entryType, (entry) => !isCoveredByFrames || visibilityHistory.isHiddenAt(entry.startTime));
      });
      observer.observe({ type: entryType });
      this.register(() => {
        observer.disconnect();
      });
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
