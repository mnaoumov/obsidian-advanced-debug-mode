import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App } from 'obsidian';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import {
  apiVersion,
  normalizePath,
  Platform
} from 'obsidian';

import type { LogsComponent } from '../diagnostics/logs-component.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  PluginLoadTimes,
  PluginLoadTimeStatistics,
  StartupReport
} from './plugin-load-times.ts';

import { LogSubfolder } from '../diagnostics/logs.ts';
import { PluginLoadTimesModal } from './plugin-load-times-modal.ts';
import {
  buildStartupReport,
  formatMilliseconds,
  formatStartupHistoryLine,
  getPluginLoadTimeStatistics
} from './plugin-load-times.ts';

/**
 * Appends the history lines to the startup history file. Desktop only: mobile has no Node.js `fs`.
 */
export interface StartupHistoryWriter {
  readonly append: (line: string) => void;
  readonly getFilePath: () => string;
  // The whole history, or an empty string when there is none yet.
  readonly read: () => string;
}

interface PluginLoadTimesComponentConstructorParams {
  readonly app: App;
  // The one in the logs folder when left out; `null` writes no history.
  readonly historyWriter?: null | StartupHistoryWriter;
  readonly logsComponent: LogsComponent;
  // `performance.now()` unless a test passes its own clock.
  readonly now?: () => number;
  readonly pluginId: string;
  readonly pluginLoadTimes: PluginLoadTimes;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

const STARTUP_HISTORY_FILE_NAME = 'startup-history.jsonl';

// The notice names this many of the slowest plugins; the modal lists them all.
const NOTICE_PLUGIN_COUNT = 3;

/**
 * Reports a measured startup at layout ready: a notice with the slowest plugins, the report the command shows, and on
 * desktop one line appended to the startup history.
 */
export class PluginLoadTimesComponent extends ComponentEx {
  private readonly app: App;
  private historyWriter: null | StartupHistoryWriter | undefined;
  private latestStartupReport: null | StartupReport = null;
  private readonly logsComponent: LogsComponent;
  private readonly now: () => number;
  private readonly pluginId: string;
  private readonly pluginLoadTimes: PluginLoadTimes;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;

  public constructor(params: PluginLoadTimesComponentConstructorParams) {
    super();
    this.app = params.app;
    this.historyWriter = params.historyWriter;
    this.logsComponent = params.logsComponent;
    this.now = params.now ?? ((): number => performance.now());
    this.pluginId = params.pluginId;
    this.pluginLoadTimes = params.pluginLoadTimes;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
  }

  public getHistoryFilePath(): null | string {
    return this.getHistoryWriter()?.getFilePath() ?? null;
  }

  public getLatestStartupReport(): null | StartupReport {
    return this.latestStartupReport;
  }

  public getPluginLoadTimes(): PluginLoadTimes {
    return this.pluginLoadTimes;
  }

  /**
   * Min, median and max per plugin over the recorded startups, or `null` where no history is kept (mobile).
   */
  public getPluginLoadTimeStatistics(): null | PluginLoadTimeStatistics[] {
    const historyWriter = this.getHistoryWriter();
    if (!historyWriter) {
      return null;
    }

    try {
      return getPluginLoadTimeStatistics(historyWriter.read());
    } catch (error) {
      console.error('Could not read the startup history', { error, filePath: historyWriter.getFilePath() });
      return null;
    }
  }

  public getPluginName(pluginId: string): string {
    return this.app.plugins.manifests[pluginId]?.name ?? pluginId;
  }

  public override onload(): void {
    const shouldMeasure = this.pluginSettingsComponent.settings.shouldMeasurePluginLoadTimes || this.pluginLoadTimes.isStartupProfiled();
    if (this.app.workspace.layoutReady || !shouldMeasure) {
      return;
    }

    // Obsidian registers a plugin before calling its `onload`, so this plugin is in the list too, and every plugin after
    // it has not started loading yet.
    const pluginIdsNotMeasured = Object.keys(this.app.plugins.plugins).filter((pluginId) => pluginId !== this.pluginId);
    let isUnloaded = false;
    this.register(() => {
      isUnloaded = true;
    });
    this.app.workspace.onLayoutReady(() => {
      if (!isUnloaded) {
        invokeAsyncSafely(() => this.reportStartup(pluginIdsNotMeasured, () => isUnloaded));
      }
    });
  }

  public openReport(): void {
    new PluginLoadTimesModal({ app: this.app, pluginLoadTimesComponent: this }).open();
  }

  private createDesktopHistoryWriter(): null | StartupHistoryWriter {
    const { logsComponent } = this;
    const filePath = logsComponent.getFilePath(LogSubfolder.Startup, STARTUP_HISTORY_FILE_NAME);
    if (filePath === null) {
      return null;
    }

    return {
      append(line: string): void {
        logsComponent.append(LogSubfolder.Startup, STARTUP_HISTORY_FILE_NAME, line);
      },
      getFilePath: (): string => filePath,
      read: (): string => logsComponent.readTrail(LogSubfolder.Startup, STARTUP_HISTORY_FILE_NAME)
    };
  }

  private getHistoryWriter(): null | StartupHistoryWriter {
    // `undefined` is "not built yet"; `null` is "no history", which a test or mobile sets.
    if (this.historyWriter === undefined) {
      this.historyWriter = this.createDesktopHistoryWriter();
    }
    return this.historyWriter;
  }

  private async getMainJsSizes(pluginIds: readonly string[]): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    for (const pluginId of pluginIds) {
      const directory = this.app.plugins.manifests[pluginId]?.dir;
      if (!directory) {
        continue;
      }
      try {
        const stat = await this.app.vault.adapter.stat(normalizePath(`${directory}/main.js`));
        if (stat) {
          sizes.set(pluginId, stat.size);
        }
      } catch (error) {
        console.error('Could not read the main.js size', { error, pluginId });
      }
    }
    return sizes;
  }

  private async reportStartup(pluginIdsNotMeasured: readonly string[], isUnloaded: () => boolean): Promise<void> {
    // Read before the first await, so the time to layout ready is not pushed back by the size lookups.
    const timeToLayoutReadyInMilliseconds = this.now();
    const timestamp = Date.now();
    const loadTimes = this.pluginLoadTimes.getStartupLoadTimes();
    const mainJsSizes = await this.getMainJsSizes([...new Set(loadTimes.map((loadTime) => loadTime.pluginId))]);
    // The recording of a profiled startup ends at layout ready too, and is saved before this resolves.
    const cpuProfilePath = await this.pluginLoadTimes.getStartupCpuProfilePath();
    if (isUnloaded()) {
      return;
    }

    const { enabledPlugins, manifests } = this.app.plugins;
    const report = buildStartupReport({
      appliedDelayInMilliseconds: this.pluginLoadTimes.getAppliedStartupDelayInMilliseconds(),
      cpuProfilePath,
      enabledPluginCount: enabledPlugins.size,
      getMainJsSizeInBytes: (pluginId) => mainJsSizes.get(pluginId) ?? null,
      getManifest: (pluginId) => manifests[pluginId] ?? null,
      loadTimes,
      obsidianVersion: apiVersion,
      platform: getPlatformName(),
      pluginIdsNotMeasured,
      timestamp,
      timeToLayoutReadyInMilliseconds
    });
    this.latestStartupReport = report;
    this.writeHistory(report);

    this.pluginNoticeComponent.showNotice(
      createFragment((f) => {
        f.appendText(
          `Layout ready after ${formatMilliseconds(report.timeToLayoutReadyInMilliseconds)}; ${String(report.plugins.length)} plugins loaded in ${formatMilliseconds(report.pluginsTotalInMilliseconds)}.`
        );
        const slowestPlugins = report.plugins.slice(0, NOTICE_PLUGIN_COUNT);
        if (slowestPlugins.length === 0) {
          return;
        }

        f.createEl('br');
        f.appendText('Slowest: ');
        for (const [index, plugin] of slowestPlugins.entries()) {
          if (index > 0) {
            f.appendText(', ');
          }
          appendCodeBlock(f, plugin.name);
          f.appendText(` (${formatMilliseconds(plugin.loadTimeInMilliseconds)})`);
        }
        f.appendText('.');
      }),
      {
        buttons: [{
          onClick: (): void => {
            this.openReport();
          },
          text: 'Show all'
        }]
      }
    );
  }

  private writeHistory(report: StartupReport): void {
    const historyWriter = this.pluginSettingsComponent.settings.shouldKeepLogs ? this.getHistoryWriter() : null;
    if (!historyWriter) {
      return;
    }

    try {
      historyWriter.append(formatStartupHistoryLine(report));
    } catch (error) {
      console.error('Could not write the startup history', { error, filePath: historyWriter.getFilePath() });
    }
  }
}

function getPlatformName(): string {
  if (Platform.isAndroidApp) {
    return 'android';
  }
  if (Platform.isIosApp) {
    return 'ios';
  }
  if (Platform.isWin) {
    return 'windows';
  }
  if (Platform.isMacOS) {
    return 'macos';
  }
  if (Platform.isLinux) {
    return 'linux';
  }
  return Platform.isMobile ? 'mobile' : 'desktop';
}
