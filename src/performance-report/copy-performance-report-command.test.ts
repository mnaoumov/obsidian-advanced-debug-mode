import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App } from 'obsidian';

import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { FreezeMonitorComponent } from '../freeze-monitor/freeze-monitor-component.ts';
import type { FreezeProfilerComponent } from '../freeze-profiler/freeze-profiler-component.ts';
import type { MemoryMonitorComponent } from '../memory/memory-monitor-component.ts';
import type { MemorySample } from '../memory/memory-monitor.ts';
import type { PluginLoadTimesComponent } from '../plugin-load-times/plugin-load-times-component.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';

import { FreezeEntryType } from '../freeze-monitor/freeze-monitor.ts';
import { BYTES_IN_MEGABYTE } from '../memory/memory-monitor.ts';
import { CopyPerformanceReportCommandHandler } from './copy-performance-report-command.ts';

interface FakeEnvironment {
  readonly obsidianVersion: string;
}

interface FakeGetBugReportEnvironmentParams {
  readonly pluginId: string;
}

vi.mock('@mnaoumov/obsidian-lib/bug-report', () => ({
  formatBugReportEnvironment: (environment: FakeEnvironment): string => `- Obsidian: ${environment.obsidianVersion}`,
  getBugReportEnvironment: vi.fn(async (params: FakeGetBugReportEnvironmentParams) => {
    await noopAsync();
    return { obsidianVersion: `1.16.0 for ${params.pluginId}` };
  })
}));

interface CreateHandlerParams {
  readonly freezeProfiler?: FreezeProfilerComponent | null;
  readonly performanceObject?: object;
  readonly samples?: null | readonly MemorySample[];
  readonly shouldUseRealClock?: boolean;
  readonly writeClipboard?: (text: string) => Promise<void>;
}

interface Handler {
  readonly handler: CopyPerformanceReportCommandHandler;
  readonly showNotice: ReturnType<typeof vi.fn>;
}

function createHandler(params: CreateHandlerParams = {}): Handler {
  const showNotice = vi.fn();
  const samples = params.samples === undefined ? [] : params.samples;
  const handler = new CopyPerformanceReportCommandHandler({
    app: castTo<App>({ plugins: { manifests: { known: { name: 'Known' } } } }),
    freezeMonitorComponent: castTo<FreezeMonitorComponent>({
      getFreezeProfiler: () => params.freezeProfiler ?? null,
      getHistory: () => [],
      getObservedEntryTypes: () => [FreezeEntryType.LongAnimationFrame]
    }),
    memoryMonitorComponent: castTo<MemoryMonitorComponent>({
      getDesktopComponent: () => samples === null ? null : { getHistory: (): readonly MemorySample[] => samples }
    }),
    ...(!params.shouldUseRealClock && { now: (): number => Date.UTC(2026, 11, 10) }),
    ...(params.performanceObject !== undefined && { performanceObject: params.performanceObject }),
    pluginId: 'advanced-debug-mode',
    pluginLoadTimesComponent: castTo<PluginLoadTimesComponent>({
      getLatestStartupReport: () => null,
      getPluginLoadTimeStatistics: () => [
        { evaluationTimes: null, id: 'known', loadTimes: { count: 2, max: 30, median: 20, min: 10 }, onloadTimes: null },
        { evaluationTimes: null, id: 'gone', loadTimes: { count: 1, max: 5, median: 5, min: 5 }, onloadTimes: null }
      ]
    }),
    pluginName: 'Advanced Debug Mode',
    pluginNoticeComponent: castTo<PluginNoticeComponent>({ showNotice }),
    pluginSettingsComponent: castTo<PluginSettingsComponent>({
      settings: { freezeThresholdInMilliseconds: 300, shouldMeasurePluginLoadTimes: false, shouldMonitorFreezes: true }
    }),
    ...(params.writeClipboard && { writeClipboard: params.writeClipboard })
  });
  return { handler, showNotice };
}

function createSample(timestamp: number, usedMegabytes: number): MemorySample {
  return {
    activity: 'command editor:save-file 1s ago',
    externalBytes: 0,
    heapLimitBytes: 4096 * BYTES_IN_MEGABYTE,
    residentSetSizeBytes: 0,
    timestamp,
    totalHeapBytes: usedMegabytes * BYTES_IN_MEGABYTE,
    usedHeapBytes: usedMegabytes * BYTES_IN_MEGABYTE,
    vaultEvents: { create: 0, delete: 0, metadataChanged: 0, modify: 0, rename: 0 }
  };
}

describe('CopyPerformanceReportCommandHandler', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should copy the report to the clipboard', async () => {
    const writeClipboard = vi.fn<(text: string) => Promise<void>>(() => noopAsync());
    const { handler, showNotice } = createHandler({ writeClipboard });
    const command = handler.buildCommand();

    expect(command.id).toBe('copy-performance-report');
    expect(command.name).toBe('Copy performance report');
    expect(command.checkCallback?.(true)).toBe(true);
    command.checkCallback?.(false);
    await vi.waitFor(() => {
      expect(showNotice).toHaveBeenCalledWith('Performance report copied. It names plugins and versions only, no notes or file names.');
    });

    const report = writeClipboard.mock.calls[0]?.[0];
    expect(report).toContain('Generated: 2026-12-10T00:00:00.000Z');
    expect(report).toContain('- Obsidian: 1.16.0 for advanced-debug-mode');
    expect(report).toContain('- Plugin load times are not measured.');
    expect(report).toContain('  - Known (known): 10 ms / 20 ms / 30 ms over 2\n  - gone: 5 ms / 5 ms / 5 ms over 1\n');
    expect(report).toContain('- Recorded this session: 0 at or over 300 ms (long-animation-frame)');
  });

  it('should use the global clipboard when none is passed', async () => {
    const writeText = vi.fn(async () => {
      await noopAsync();
    });
    vi.stubGlobal('activeWindow', { navigator: { clipboard: { writeText } } });
    const { handler, showNotice } = createHandler();

    handler.buildCommand().checkCallback?.(false);
    await vi.waitFor(() => {
      expect(showNotice).toHaveBeenCalledOnce();
    });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Performance report (Advanced Debug Mode)'));
  });

  it('should say so when the clipboard refuses', async () => {
    const error = new Error('denied');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { handler, showNotice } = createHandler({
      writeClipboard: async () => {
        await noopAsync();
        throw error;
      }
    });

    handler.buildCommand().checkCallback?.(false);
    await vi.waitFor(() => {
      expect(showNotice).toHaveBeenCalledWith('Could not copy the performance report. It is in the console.');
    });
    expect(consoleError).toHaveBeenCalledWith('Could not copy the performance report', expect.objectContaining({ error }));
    consoleError.mockRestore();
  });

  it('should name the freeze profiler\'s culprits while it runs', async () => {
    const freezeProfiler = castTo<FreezeProfilerComponent>({
      getRecords: () => [],
      getTotals: () => ({ blockedTimeInMilliseconds: 2500, culprits: [{ culprit: { kind: 'plugin', pluginId: 'known' }, timeInMilliseconds: 2500 }] }),
      getWindowInMilliseconds: () => 60_000,
      isRunning: () => true
    });

    const report = await createHandler({ freezeProfiler }).handler.buildReport();

    expect(report).toContain('- Freeze profiler, blocked 2.5 s of the last 60 s: Known (known) 2.5 s\n- Profiled segments with freezes: 0\n');
  });

  it('should say the freeze profiler does not run when it is stopped or missing', async () => {
    const stopped = castTo<FreezeProfilerComponent>({ isRunning: () => false });

    expect(await createHandler({ freezeProfiler: stopped }).handler.buildReport()).toContain('- The freeze profiler does not run');
    expect(await createHandler({ freezeProfiler: null }).handler.buildReport()).toContain('- The freeze profiler does not run');
  });

  it('should take the memory monitor\'s latest sample and its growth', async () => {
    const { handler } = createHandler({ samples: [createSample(0, 500), createSample(60_000, 512)] });

    const report = await handler.buildReport();

    expect(report).toContain('- Heap: 512 MB of 4.00 GB (13%), from memory monitor\n- Growth: +12 MB per minute');
  });

  it('should fall back to performance.memory without monitor samples', async () => {
    const performanceObject = { memory: { jsHeapSizeLimit: 4096 * BYTES_IN_MEGABYTE, usedJSHeapSize: 1024 * BYTES_IN_MEGABYTE } };

    expect(await createHandler({ performanceObject, samples: [] }).handler.buildReport()).toContain('from performance.memory');
    expect(await createHandler({ performanceObject, samples: null }).handler.buildReport()).toContain('from performance.memory');
  });

  it('should read the global performance when none is passed', async () => {
    vi.stubGlobal('performance', { memory: { jsHeapSizeLimit: 2048 * BYTES_IN_MEGABYTE, usedJSHeapSize: 512 * BYTES_IN_MEGABYTE } });

    const report = await createHandler({ shouldUseRealClock: true }).handler.buildReport();
    expect(report).toContain('- Heap: 512 MB of 2.00 GB (25%), from performance.memory');
    expect(report).not.toContain('Generated: 2026-12-10T00:00:00.000Z');
  });
});
