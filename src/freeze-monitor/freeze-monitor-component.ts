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

import { getDiagnosticsFolder } from '../diagnostics/diagnostics-folder.ts';
import { FreezeHistoryModal } from './freeze-history-modal.ts';
import {
  buildFreezeRecordFromLongAnimationFrame,
  buildFreezeRecordFromLongTask,
  formatFreezeStatusBarText,
  formatFreezeTrailLine,
  FreezeEntryType,
  FreezeHistory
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
  // Built from Node.js on desktop when left out; `null` writes no trail.
  readonly trailWriter?: FreezeTrailWriter | null;
}

interface PerformanceObserverLike {
  readonly disconnect: () => void;
  readonly observe: (options: PerformanceObserverInit) => void;
}

interface RunningCommand {
  readonly id: string;
  readonly startedAt: number;
}

const FREEZE_TRAIL_FILE_NAME = 'freeze-trail.jsonl';
const HISTORY_CAPACITY = 500;
const MILLISECONDS_IN_SECOND = 1000;
const STATUS_BAR_CLASS = 'advanced-debug-mode-freeze-status';

/**
 * Watches the renderer for freezes: frames (`long-animation-frame`) or tasks (`longtask`, where frames are not reported)
 * longer than the threshold. Shows a status bar readout, keeps a history, and on desktop appends each freeze to a trail.
 *
 * Chromium names the script behind a frame only for code whose source URL it reports, and it drops the entries of code
 * loaded as `plugin:<id>`, which is every plugin's code. So a freeze is attributed to Obsidian or to a script URL where
 * Chromium says so, the rest is `Not attributed`, and the last command is kept beside it as context.
 */
export class FreezeMonitorComponent extends MonkeyAroundComponent implements FreezeProfilerHost {
  private readonly addStatusBarItem: () => HTMLElement;
  private readonly app: App;
  private readonly createFreezeProfiler: ((host: FreezeProfilerHost) => FreezeProfilerComponent) | null;
  // Built once and added again on each load, so its records, its window and its notice cooldown outlive a reload.
  private freezeProfiler: FreezeProfilerComponent | null = null;
  private readonly history = new FreezeHistory(HISTORY_CAPACITY);
  private isTrailFailureLogged = false;
  private lastCommand: null | RunningCommand = null;
  private readonly now: () => number;
  private observedEntryType: FreezeEntryType | null = null;
  private readonly performanceNow: () => number;
  private readonly performanceObserverApi: null | PerformanceObserverApi;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  private statusBarItem: HTMLElement | null = null;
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
    this.trailWriter = params.trailWriter;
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
   * What was running: the last command and how long ago it started, or an empty string.
   *
   * @returns The text.
   */
  public getActivity(): string {
    if (!this.lastCommand) {
      return '';
    }

    const seconds = Math.round((this.now() - this.lastCommand.startedAt) / MILLISECONDS_IN_SECOND);
    return `command ${this.lastCommand.id} ${String(seconds)}s ago`;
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
   * The entry type being observed, or `null` when the monitor is off or the runtime reports neither (iOS).
   */
  public getObservedEntryType(): FreezeEntryType | null {
    return this.observedEntryType;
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
      patchHandler: ({ fallback, originalArguments: [command] }) => {
        this.lastCommand = { id: command.id, startedAt: this.now() };
        return fallback();
      }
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

    const entryType = [FreezeEntryType.LongAnimationFrame, FreezeEntryType.LongTask].find((type) => api.supportedEntryTypes.includes(type));
    if (entryType === undefined) {
      return;
    }

    const observer = api.create((entries) => {
      this.onEntries(entries, entryType);
    });
    observer.observe({ type: entryType });
    this.observedEntryType = entryType;
    this.register(() => {
      observer.disconnect();
      this.observedEntryType = null;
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
