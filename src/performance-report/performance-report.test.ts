import {
  describe,
  expect,
  it
} from 'vitest';

import type { FreezeRecord } from '../freeze-monitor/freeze-monitor.ts';
import type { FreezeProfileRecord } from '../freeze-profiler/freeze-blame.ts';
import type {
  PluginLoadTime,
  PluginLoadTimeStatistics,
  StartupReport
} from '../plugin-load-times/plugin-load-times.ts';

import {
  buildFreezeRecordFromLongAnimationFrame,
  FreezeEntryType
} from '../freeze-monitor/freeze-monitor.ts';
import { BYTES_IN_MEGABYTE } from '../memory/memory-monitor.ts';
import { buildStartupReport } from '../plugin-load-times/plugin-load-times.ts';
import {
  buildPerformanceReport,
  formatReportActivity,
  formatReportFreezeSource,
  MemoryReadingSource,
  readPerformanceMemory
} from './performance-report.ts';

type BuildPerformanceReportParams = Parameters<typeof buildPerformanceReport>[0];

// The list lengths of D2, as the report cuts them.
const REPORT_PLUGIN_COUNT = 10;
const REPORT_FREEZE_COUNT = 5;
const GENERATED_AT = Date.UTC(2026, 11, 10, 7, 30);
const LINTER = { kind: 'plugin', pluginId: 'linter' } as const;

function createFreeze(duration: number, startTime: number, sourceUrls: readonly string[], activity = 'command editor:save-file 2s ago'): FreezeRecord {
  return buildFreezeRecordFromLongAnimationFrame({
    blockingDuration: duration - 50,
    duration,
    scripts: sourceUrls.map((sourceURL) => ({ duration: 10, invoker: 'TimerHandler:setTimeout', sourceURL })),
    startTime
  }, { activity, timeOrigin: GENERATED_AT });
}

function createLoadTime(pluginId: string, loadTimeInMilliseconds: number, evaluationTimeInMilliseconds: null | number): PluginLoadTime {
  return { evaluationTimeInMilliseconds, isStartup: true, loadTimeInMilliseconds, pluginId, timestamp: GENERATED_AT };
}

function createParams(overrides: Partial<BuildPerformanceReportParams> = {}): BuildPerformanceReportParams {
  return {
    environment: '- Plugin: advanced-debug-mode 1.18.0\n- Obsidian: 1.16.0 (installer 1.15.0)',
    freezes: {
      observedEntryTypes: [FreezeEntryType.LongAnimationFrame, FreezeEntryType.LongTask],
      profiler: null,
      records: [],
      shouldMonitorFreezes: true,
      thresholdInMilliseconds: 200
    },
    generatedAt: GENERATED_AT,
    getPluginName: (pluginId) => pluginId === 'known' ? 'Known' : null,
    memory: null,
    pluginName: 'Advanced Debug Mode',
    shouldMeasurePluginLoadTimes: true,
    startup: null,
    statistics: null,
    ...overrides
  };
}

function createProfileRecord(timestamp: number, blockedTimeInMilliseconds: number, activity: string): FreezeProfileRecord {
  return {
    activity,
    analysis: {
      blockedTimeInMilliseconds,
      durationInMilliseconds: 10_000,
      freezes: [{ credits: [{ culprit: LINTER, timeInMilliseconds: blockedTimeInMilliseconds }], durationInMilliseconds: blockedTimeInMilliseconds, startOffsetInMilliseconds: 0 }],
      garbageCollectionInMilliseconds: 0,
      shares: [{ culprit: LINTER, garbageCollectionInMilliseconds: 0, heaviestStack: ['walk app://x/F:/Vault/Secret.js:1'], ownTimeInMilliseconds: blockedTimeInMilliseconds }]
    },
    hadKeepAlive: true,
    ownTimeInMilliseconds: 10,
    profileFilePath: 'C:/Temp/Secret/freeze-profile.cpuprofile',
    timestamp,
    unrecordedGapInMilliseconds: 0,
    waitInMilliseconds: 0
  };
}

function createStartup(loadTimes: readonly PluginLoadTime[], pluginIdsNotMeasured: readonly string[] = [], cpuProfilePath: null | string = null): StartupReport {
  return buildStartupReport({
    appliedDelayInMilliseconds: 50,
    cpuProfilePath,
    enabledPluginCount: loadTimes.length + pluginIdsNotMeasured.length + 1,
    getMainJsSizeInBytes: (pluginId) => pluginId === 'linter' ? 1_572_864 : null,
    getManifest: (pluginId) => {
      if (pluginId === 'linter') {
        return { name: 'Linter', version: '1.2.3' };
      }
      return pluginId.startsWith('plugin-') ? { name: pluginId, version: '' } : null;
    },
    loadTimes,
    obsidianVersion: '1.16.0',
    platform: 'windows',
    pluginIdsNotMeasured,
    timestamp: GENERATED_AT - 60_000,
    timeToLayoutReadyInMilliseconds: 3456.4
  });
}

function createStatistics(id: string, median: number): PluginLoadTimeStatistics {
  return {
    evaluationTimes: null,
    id,
    loadTimes: { count: 4, max: median * 2, median, min: median / 2 },
    onloadTimes: null
  };
}

function getPluginName(pluginId: string): null | string {
  return pluginId === 'known' ? 'Known' : null;
}

describe('buildPerformanceReport', () => {
  it('should lay out the sections around the environment', () => {
    const report = buildPerformanceReport(createParams());

    expect(report).toMatch(/^Performance report \(Advanced Debug Mode\)\nGenerated: 2026-12-10T07:30:00\.000Z\n\nEnvironment\n- Plugin: advanced-debug-mode 1\.18\.0\n/);
    expect(report).toContain('\n\nStartup\n');
    expect(report).toContain('\n\nFreezes\n');
    expect(report).toContain('\n\nMemory\n- This runtime does not report its heap.\n');
    expect(report.endsWith('\n')).toBe(true);
  });

  it('should list the slowest plugins of the last startup with the evaluation and onload split', () => {
    const report = buildPerformanceReport(createParams({
      startup: createStartup([
        createLoadTime('linter', 900, 300),
        createLoadTime('unnamed', 120, null),
        createLoadTime('plugin-a', 80, 20)
      ], ['early-plugin'])
    }));

    expect(report).toContain('- Measured at: 2026-12-10T07:29:00.000Z');
    expect(report).toContain('- Time to layout ready: 3456 ms, including 50 ms of delays Advanced Debug Mode added');
    expect(report).toContain('- Plugins measured: 3 of 5 enabled, 1100 ms in total');
    expect(report).toContain('- Slowest plugins (load = evaluation + onload):\n  - Linter (linter) 1.2.3: 900 ms = 300 ms + 600 ms, main.js 1.5 MB\n  - unnamed: 120 ms\n  - plugin-a: 80 ms = 20 ms + 60 ms\n');
    expect(report).toContain('- Loaded before Advanced Debug Mode, so not measured: early-plugin');
    expect(report).toContain('Settings > General > the timer button beside Notify if startup takes longer than expected > Copy');
    expect(report).not.toContain('and 0 more');
  });

  it('should cut the plugin lists and count the rest', () => {
    const loadTimes = Array.from({ length: REPORT_PLUGIN_COUNT + 2 }, (_, index) => createLoadTime(`plugin-${String(index).padStart(2, '0')}`, 100 + index, null));
    const statistics = Array.from({ length: REPORT_PLUGIN_COUNT + 3 }, (_, index) => createStatistics(index === 0 ? 'known' : `plugin-${String(index)}`, 200 - index));
    const report = buildPerformanceReport(createParams({ startup: createStartup(loadTimes), statistics }));

    expect(report).toContain('  - and 2 more\n');
    expect(report).toContain('  - and 3 more\n');
    expect(report).toContain('- Over the recorded startups (up to 4), by median load (min / median / max):\n  - Known (known): 100 ms / 200 ms / 400 ms over 4\n  - plugin-1: ');
    expect(report).not.toContain('- Loaded before');
  });

  it('should leave out an empty plugin list', () => {
    const report = buildPerformanceReport(createParams({ startup: createStartup([]), statistics: [] }));

    expect(report).toContain('- Plugins measured: 0 of 1 enabled, 0 ms in total');
    expect(report).not.toContain('Slowest plugins');
    expect(report).not.toContain('Over the recorded startups');
  });

  it('should say how to get the startup measured', () => {
    expect(buildPerformanceReport(createParams())).toContain('- Plugin load times are measured from the next startup on: restart Obsidian, then copy the report again.');
    expect(buildPerformanceReport(createParams({ shouldMeasurePluginLoadTimes: false }))).toContain(
      '- Plugin load times are not measured. Turn on Measure plugin load times in the plugin settings, then restart Obsidian.'
    );
  });

  it('should list the worst freezes first, without script URLs or file names', () => {
    const records = [
      createFreeze(300, 1000, ['plugin:known', 'app://obsidian.md/app.js']),
      createFreeze(1500, 2000, ['app://5f3c/F:/Vault/Secret note.js'], 'command templater-obsidian:Templates/Secret.md 4s ago'),
      createFreeze(250, 3000, [], ''),
      ...Array.from({ length: REPORT_FREEZE_COUNT }, (_, index) => createFreeze(210, 4000 + index, []))
    ];
    const report = buildPerformanceReport(createParams({ freezes: { observedEntryTypes: [FreezeEntryType.LongAnimationFrame, FreezeEntryType.LongTask], profiler: null, records, shouldMonitorFreezes: true, thresholdInMilliseconds: 200 } }));

    expect(report).toContain('- Recorded this session: 8 at or over 200 ms (long-animation-frame, longtask)\n');
    expect(report).toContain('  - 1.5 s at 2026-12-10T07:30:02.000Z, blocking 1.4 s: Not attributed 1.5 s, another script 10 ms; last command from templater-obsidian 4s ago\n');
    expect(report).toContain('  - 300 ms at 2026-12-10T07:30:01.000Z, blocking 250 ms: Not attributed 280 ms, Known (known) 10 ms, Obsidian 10 ms; last command editor:save-file 2s ago\n');
    expect(report).toContain('  - 250 ms at 2026-12-10T07:30:03.000Z, blocking 200 ms: Not attributed 250 ms\n');
    expect(report).toContain('  - and 3 more\n');
    expect(report).not.toContain('Secret');
  });

  it('should say when no freezes can be recorded', () => {
    expect(buildPerformanceReport(createParams({ freezes: { observedEntryTypes: [], profiler: null, records: [], shouldMonitorFreezes: false, thresholdInMilliseconds: 200 } })))
      .toContain('- The freeze monitor is off. Turn on Monitor freezes in the plugin settings, then reproduce the problem.');
    expect(buildPerformanceReport(createParams({ freezes: { observedEntryTypes: [], profiler: null, records: [], shouldMonitorFreezes: true, thresholdInMilliseconds: 200 } })))
      .toContain('- This runtime reports neither long animation frames nor long tasks, so no freezes are recorded.');
  });

  it('should name the plugins the freeze profiler charged, worst segments first, without stacks or paths', () => {
    const records = [
      createProfileRecord(GENERATED_AT - 30_000, 1200, 'command templater-obsidian:Templates/Secret.md 1s ago'),
      createProfileRecord(GENERATED_AT - 20_000, 3400, ''),
      ...Array.from({ length: REPORT_FREEZE_COUNT }, (_, index) => createProfileRecord(GENERATED_AT - 10_000 + index, 500, ''))
    ];
    const report = buildPerformanceReport(createParams({
      freezes: {
        observedEntryTypes: [FreezeEntryType.LongAnimationFrame, FreezeEntryType.LongTask],
        profiler: {
          records,
          totals: { blockedTimeInMilliseconds: 4600, culprits: [{ culprit: LINTER, timeInMilliseconds: 4600 }] },
          windowInMilliseconds: 60_000
        },
        records: [],
        shouldMonitorFreezes: true,
        thresholdInMilliseconds: 200
      },
      getPluginName: (pluginId) => pluginId === 'linter' ? 'Linter' : null
    }));

    expect(report).toContain('- Freeze profiler, blocked 4.6 s of the last 60 s: Linter (linter) 4.6 s\n- Profiled segments with freezes: 7\n');
    expect(report).toContain('  - 2026-12-10T07:29:40.000Z, blocked 3.4 s in 1 freeze(s), the longest 3.4 s: Linter (linter) 3.4 s, 100%\n');
    expect(report).toContain('  - 2026-12-10T07:29:30.000Z, blocked 1.2 s in 1 freeze(s), the longest 1.2 s: Linter (linter) 1.2 s, 100%; last command from templater-obsidian 1s ago\n');
    expect(report).toContain('  - and 2 more\n');
    expect(report).not.toContain('Secret');
  });

  it('should leave out the culprit list of an idle profiler window', () => {
    const report = buildPerformanceReport(createParams({
      freezes: {
        observedEntryTypes: [FreezeEntryType.LongAnimationFrame, FreezeEntryType.LongTask],
        profiler: { records: [], totals: { blockedTimeInMilliseconds: 0, culprits: [] }, windowInMilliseconds: 60_000 },
        records: [],
        shouldMonitorFreezes: true,
        thresholdInMilliseconds: 200
      }
    }));

    expect(report).toContain('- Freeze profiler, blocked 0 s of the last 60 s\n- Profiled segments with freezes: 0\n');
  });

  it('should say a startup CPU profile exists without its path', () => {
    const report = buildPerformanceReport(createParams({ startup: createStartup([], [], 'C:/Temp/Secret/startup-cpu-profile.cpuprofile') }));

    expect(report).toContain('- A CPU profile of this startup was saved in the logs folder.\n');
    expect(report).not.toContain('Secret');
  });

  it('should name a freeze with no attribution at all', () => {
    const record: FreezeRecord = {
      activity: '',
      attributions: [],
      blockingDurationInMilliseconds: 0,
      durationInMilliseconds: 400,
      entryType: FreezeEntryType.LongTask,
      timestamp: GENERATED_AT
    };
    const report = buildPerformanceReport(createParams({ freezes: { observedEntryTypes: [FreezeEntryType.LongTask], profiler: null, records: [record], shouldMonitorFreezes: true, thresholdInMilliseconds: 200 } }));

    expect(report).toContain('  - 400 ms at 2026-12-10T07:30:00.000Z, blocking 0 ms: Not attributed\n');
  });

  it('should report the heap against its limit, with the growth when the monitor has it', () => {
    const fromMonitor = buildPerformanceReport(createParams({
      memory: { growthPerMinuteInBytes: 3 * BYTES_IN_MEGABYTE, heapLimitBytes: 4096 * BYTES_IN_MEGABYTE, source: MemoryReadingSource.Monitor, usedHeapBytes: 512 * BYTES_IN_MEGABYTE }
    }));
    expect(fromMonitor).toContain('- Heap: 512 MB of 4.00 GB (13%), from memory monitor\n- Growth: +3 MB per minute over the monitor\'s samples\n');

    const shrinking = buildPerformanceReport(createParams({
      memory: { growthPerMinuteInBytes: -2 * BYTES_IN_MEGABYTE, heapLimitBytes: 4096 * BYTES_IN_MEGABYTE, source: MemoryReadingSource.Monitor, usedHeapBytes: 512 * BYTES_IN_MEGABYTE }
    }));
    expect(shrinking).toContain('- Growth: -2 MB per minute');

    const fromChromium = buildPerformanceReport(createParams({
      memory: { growthPerMinuteInBytes: null, heapLimitBytes: 4096 * BYTES_IN_MEGABYTE, source: MemoryReadingSource.PerformanceMemory, usedHeapBytes: 1024 * BYTES_IN_MEGABYTE }
    }));
    expect(fromChromium).toContain('- Heap: 1.00 GB of 4.00 GB (25%), from performance.memory\n');
    expect(fromChromium).not.toContain('Growth');
  });
});

describe('formatReportActivity', () => {
  it('should keep a plain command id', () => {
    expect(formatReportActivity('command editor:save-file 2s ago')).toBe('command editor:save-file 2s ago');
  });

  it('should keep only the prefix of a command id that can hold a file name', () => {
    expect(formatReportActivity('command templater-obsidian:Templates/Daily.md 0s ago')).toBe('command from templater-obsidian 0s ago');
    expect(formatReportActivity('command my.plugin/Notes/x.md 1s ago')).toBe('command 1s ago');
  });

  it('should give nothing for an activity the monitor did not write as a command', () => {
    expect(formatReportActivity('')).toBeNull();
    expect(formatReportActivity('something else')).toBeNull();
  });
});

describe('formatReportFreezeSource', () => {
  it('should name Obsidian, plugins and the rest without a URL', () => {
    expect(formatReportFreezeSource({ kind: 'obsidian' }, getPluginName)).toBe('Obsidian');
    expect(formatReportFreezeSource({ kind: 'plugin', pluginId: 'known' }, getPluginName)).toBe('Known (known)');
    expect(formatReportFreezeSource({ kind: 'plugin', pluginId: 'gone' }, getPluginName)).toBe('gone');
    expect(formatReportFreezeSource({ kind: 'script', url: 'app://x/F:/Vault/a.js' }, getPluginName)).toBe('another script');
    expect(formatReportFreezeSource({ kind: 'unattributed' }, getPluginName)).toBe('Not attributed');
  });
});

describe('readPerformanceMemory', () => {
  it('should read Chromium\'s performance.memory', () => {
    expect(readPerformanceMemory({ memory: { jsHeapSizeLimit: 4096, usedJSHeapSize: 1024 } })).toEqual({
      growthPerMinuteInBytes: null,
      heapLimitBytes: 4096,
      source: MemoryReadingSource.PerformanceMemory,
      usedHeapBytes: 1024
    });
  });

  it('should give nothing where the runtime does not report the heap', () => {
    expect(readPerformanceMemory({})).toBeNull();
    expect(readPerformanceMemory({ memory: null })).toBeNull();
    expect(readPerformanceMemory({ memory: { jsHeapSizeLimit: 4096 } })).toBeNull();
    expect(readPerformanceMemory({ memory: { usedJSHeapSize: 1024 } })).toBeNull();
    expect(readPerformanceMemory({ memory: { jsHeapSizeLimit: 0, usedJSHeapSize: 0 } })).toBeNull();
  });
});
