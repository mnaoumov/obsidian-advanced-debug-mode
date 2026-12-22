import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App } from 'obsidian';

import {
  formatBugReportEnvironment,
  getBugReportEnvironment
} from '@mnaoumov/obsidian-lib/bug-report';
import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

import type { FreezeMonitorComponent } from '../freeze-monitor/freeze-monitor-component.ts';
import type { MemoryMonitorComponent } from '../memory/memory-monitor-component.ts';
import type { PluginLoadTimesComponent } from '../plugin-load-times/plugin-load-times-component.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  FreezeProfilerReportInput,
  MemoryReading
} from './performance-report.ts';

import { getHeapGrowthPerMinute } from '../memory/memory-monitor.ts';
import {
  buildPerformanceReport,
  MemoryReadingSource,
  readPerformanceMemory
} from './performance-report.ts';

interface CopyPerformanceReportCommandHandlerConstructorParams {
  readonly app: App;
  readonly freezeMonitorComponent: FreezeMonitorComponent;
  readonly memoryMonitorComponent: MemoryMonitorComponent;
  // `Date.now()` unless a test passes its own clock.
  readonly now?: () => number;
  // The global `performance` unless a test passes its own.
  readonly performanceObject?: object;
  readonly pluginId: string;
  readonly pluginLoadTimesComponent: PluginLoadTimesComponent;
  readonly pluginName: string;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // `navigator.clipboard.writeText` unless a test passes its own.
  readonly writeClipboard?: (text: string) => Promise<void>;
}

/**
 * Copies one plain-text block for a bug report: versions, device, plugins, the last measured startup, the worst freezes
 * and the heap. Works on every platform; each section says what it lacks there.
 */
export class CopyPerformanceReportCommandHandler extends GlobalCommandHandler {
  private readonly params: CopyPerformanceReportCommandHandlerConstructorParams;

  public constructor(params: CopyPerformanceReportCommandHandlerConstructorParams) {
    super({
      icon: 'clipboard-copy',
      id: 'copy-performance-report',
      name: 'Copy performance report'
    });
    this.params = params;
  }

  /**
   * Builds the report from the current state.
   *
   * @returns The report.
   */
  public async buildReport(): Promise<string> {
    const { app, freezeMonitorComponent, pluginId, pluginLoadTimesComponent, pluginName, pluginSettingsComponent } = this.params;
    const environment = await getBugReportEnvironment({ app, pluginId });
    const { settings } = pluginSettingsComponent;
    return buildPerformanceReport({
      environment: formatBugReportEnvironment(environment),
      freezes: {
        observedEntryTypes: freezeMonitorComponent.getObservedEntryTypes(),
        profiler: this.readFreezeProfiler(),
        records: freezeMonitorComponent.getHistory(),
        shouldMonitorFreezes: settings.shouldMonitorFreezes,
        thresholdInMilliseconds: settings.freezeThresholdInMilliseconds
      },
      generatedAt: (this.params.now ?? Date.now)(),
      getPluginName: (id) => app.plugins.manifests[id]?.name ?? null,
      memory: this.readMemory(),
      pluginName,
      shouldMeasurePluginLoadTimes: settings.shouldMeasurePluginLoadTimes,
      startup: pluginLoadTimesComponent.getLatestStartupReport(),
      statistics: pluginLoadTimesComponent.getPluginLoadTimeStatistics()
    });
  }

  protected override async execute(): Promise<void> {
    const report = await this.buildReport();
    const writeClipboard = this.params.writeClipboard ?? ((text: string): Promise<void> => activeWindow.navigator.clipboard.writeText(text));
    try {
      await writeClipboard(report);
    } catch (error) {
      console.error('Could not copy the performance report', { error, report });
      this.params.pluginNoticeComponent.showNotice('Could not copy the performance report. It is in the console.');
      return;
    }
    this.params.pluginNoticeComponent.showNotice('Performance report copied. It names plugins and versions only, no notes or file names.');
  }

  private readFreezeProfiler(): FreezeProfilerReportInput | null {
    const profiler = this.params.freezeMonitorComponent.getFreezeProfiler();
    if (!profiler?.isRunning()) {
      return null;
    }
    return {
      records: profiler.getRecords(),
      totals: profiler.getTotals(),
      windowInMilliseconds: profiler.getWindowInMilliseconds()
    };
  }

  private readMemory(): MemoryReading | null {
    // The monitor's latest sample is exact and comes with a growth rate; without it, Chromium's rounded reading.
    const samples = this.params.memoryMonitorComponent.getDesktopComponent()?.getHistory() ?? [];
    const latest = samples.at(-1);
    if (latest) {
      return {
        growthPerMinuteInBytes: getHeapGrowthPerMinute(samples),
        heapLimitBytes: latest.heapLimitBytes,
        source: MemoryReadingSource.Monitor,
        usedHeapBytes: latest.usedHeapBytes
      };
    }
    return readPerformanceMemory(this.params.performanceObject ?? performance);
  }
}
