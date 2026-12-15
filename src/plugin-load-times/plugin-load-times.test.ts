import {
  describe,
  expect,
  it
} from 'vitest';

import type {
  PluginLoadTime,
  StartupReport
} from './plugin-load-times.ts';

import {
  buildStartupReport,
  formatBytes,
  formatMilliseconds,
  formatMillisecondsOrEmpty,
  formatStartupHistoryLine,
  getPluginLoadTimeStatistics,
  getShareInPercent,
  PluginLoadTimes
} from './plugin-load-times.ts';

interface TestManifest {
  readonly name: string;
  readonly version: string;
}

const TIMESTAMP = Date.UTC(2026, 10, 27, 9, 30);

function buildReport(loadTimes: readonly PluginLoadTime[], pluginIdsNotMeasured: readonly string[] = []): StartupReport {
  const manifests: Record<string, TestManifest> = {
    alpha: { name: 'Alpha', version: '1.0.0' },
    beta: { name: 'Beta', version: '2.0.0' },
    early: { name: 'Early', version: '3.0.0' }
  };
  return buildStartupReport({
    appliedDelayInMilliseconds: 500,
    cpuProfilePath: '/diagnostics/startup-cpu-profile.cpuprofile',
    enabledPluginCount: 4,
    getMainJsSizeInBytes: (pluginId) => pluginId === 'alpha' ? 2048 : null,
    getManifest: (pluginId) => manifests[pluginId] ?? null,
    loadTimes,
    obsidianVersion: '1.15.1',
    platform: 'windows',
    pluginIdsNotMeasured,
    timestamp: TIMESTAMP,
    timeToLayoutReadyInMilliseconds: 1234.56
  });
}

function historyLine(plugins: readonly (null | Record<string, unknown>)[]): string {
  return `${JSON.stringify({ plugins, time: '2026-11-27T09:30:00.000Z' })}\n`;
}

function loadTime(pluginId: string, loadTimeInMilliseconds: number, isStartup = true, evaluationTimeInMilliseconds: null | number = null): PluginLoadTime {
  return { evaluationTimeInMilliseconds, isStartup, loadTimeInMilliseconds, pluginId, timestamp: TIMESTAMP };
}

describe('PluginLoadTimes', () => {
  it('should keep startup loads and later loads apart, and add up the startup delays', () => {
    const pluginLoadTimes = new PluginLoadTimes();
    pluginLoadTimes.record(loadTime('alpha', 10));
    pluginLoadTimes.record(loadTime('beta', 20, false));
    pluginLoadTimes.addAppliedStartupDelay(100);
    pluginLoadTimes.addAppliedStartupDelay(50);

    expect(pluginLoadTimes.getStartupLoadTimes()).toEqual([loadTime('alpha', 10)]);
    expect(pluginLoadTimes.getLaterLoadTimes()).toEqual([loadTime('beta', 20, false)]);
    expect(pluginLoadTimes.getAppliedStartupDelayInMilliseconds()).toBe(150);
  });
});

describe('buildStartupReport', () => {
  it('should list the plugins slowest first with their names, versions and total', () => {
    const report = buildReport([loadTime('alpha', 10), loadTime('beta', 30), loadTime('unknown', 20)], ['early', 'no-manifest']);

    expect(report.plugins).toEqual([
      {
        evaluationTimeInMilliseconds: null,
        id: 'beta',
        loadTimeInMilliseconds: 30,
        mainJsSizeInBytes: null,
        name: 'Beta',
        onloadTimeInMilliseconds: null,
        version: '2.0.0'
      },
      {
        evaluationTimeInMilliseconds: null,
        id: 'unknown',
        loadTimeInMilliseconds: 20,
        mainJsSizeInBytes: null,
        name: 'unknown',
        onloadTimeInMilliseconds: null,
        version: ''
      },
      {
        evaluationTimeInMilliseconds: null,
        id: 'alpha',
        loadTimeInMilliseconds: 10,
        mainJsSizeInBytes: 2048,
        name: 'Alpha',
        onloadTimeInMilliseconds: null,
        version: '1.0.0'
      }
    ]);
    expect(report.pluginsTotalInMilliseconds).toBe(60);
    expect(report.pluginsNotMeasured).toEqual([{ id: 'early', name: 'Early' }, { id: 'no-manifest', name: 'no-manifest' }]);
    expect(report.timeToLayoutReadyInMilliseconds).toBe(1234.56);
  });

  it('should split each load into its evaluation and its onload where the evaluation was seen', () => {
    const report = buildReport([loadTime('alpha', 50, true, 20), loadTime('beta', 30)]);
    expect(report.plugins.map(({ evaluationTimeInMilliseconds, id, onloadTimeInMilliseconds }) => ({ evaluationTimeInMilliseconds, id, onloadTimeInMilliseconds })))
      .toEqual([
        { evaluationTimeInMilliseconds: 20, id: 'alpha', onloadTimeInMilliseconds: 30 },
        { evaluationTimeInMilliseconds: null, id: 'beta', onloadTimeInMilliseconds: null }
      ]);
  });

  it('should keep only the last load of a plugin loaded twice, and order ties by name', () => {
    const report = buildReport([loadTime('beta', 99), loadTime('beta', 10), loadTime('alpha', 10)]);
    expect(report.plugins.map((plugin) => plugin.id)).toEqual(['alpha', 'beta']);
    expect(report.pluginsTotalInMilliseconds).toBe(20);
  });
});

describe('formatStartupHistoryLine', () => {
  it('should write one JSON object ending in a newline, rounded to a tenth of a millisecond', () => {
    const line = formatStartupHistoryLine(buildReport([loadTime('alpha', 10.04, true, 4.02), loadTime('beta', 30.06)], ['early']));

    expect(line.endsWith('\n')).toBe(true);
    expect(line.indexOf('\n')).toBe(line.length - 1);
    expect(JSON.parse(line)).toEqual({
      appliedDelayInMilliseconds: 500,
      cpuProfilePath: '/diagnostics/startup-cpu-profile.cpuprofile',
      enabledPluginCount: 4,
      obsidianVersion: '1.15.1',
      platform: 'windows',
      plugins: [
        {
          evaluationTimeInMilliseconds: null,
          id: 'beta',
          loadTimeInMilliseconds: 30.1,
          mainJsSizeInBytes: null,
          onloadTimeInMilliseconds: null,
          version: '2.0.0'
        },
        {
          evaluationTimeInMilliseconds: 4,
          id: 'alpha',
          loadTimeInMilliseconds: 10,
          mainJsSizeInBytes: 2048,
          onloadTimeInMilliseconds: 6,
          version: '1.0.0'
        }
      ],
      pluginsNotMeasured: ['early'],
      pluginsTotalInMilliseconds: 40.1,
      time: '2026-11-27T09:30:00.000Z',
      timeToLayoutReadyInMilliseconds: 1234.6
    });
  });
});

describe('formatMilliseconds', () => {
  it('should round to whole milliseconds', () => {
    expect(formatMilliseconds(12.6)).toBe('13 ms');
    expect(formatMilliseconds(0)).toBe('0 ms');
  });
});

describe('getShareInPercent', () => {
  it('should give each plugin its share of the total, and 0 when the total is 0', () => {
    const report = buildReport([loadTime('alpha', 10), loadTime('beta', 30)]);
    expect(report.plugins.map((plugin) => getShareInPercent(plugin, report))).toEqual([75, 25]);

    const emptyReport = buildReport([loadTime('alpha', 0)]);
    const [plugin] = emptyReport.plugins;
    expect(plugin && getShareInPercent(plugin, emptyReport)).toBe(0);
  });
});

describe('formatBytes', () => {
  it('should pick bytes, kilobytes or megabytes, and leave an unknown size empty', () => {
    expect(formatBytes(null)).toBe('');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024 + 100 * 1024)).toBe('3.1 MB');
  });
});

describe('formatMillisecondsOrEmpty', () => {
  it('should leave an unknown time empty', () => {
    expect(formatMillisecondsOrEmpty(null)).toBe('');
    expect(formatMillisecondsOrEmpty(4.4)).toBe('4 ms');
  });
});

describe('getPluginLoadTimeStatistics', () => {
  it('should give min, median and max per plugin, slowest median first, and skip lines that do not parse', () => {
    const history = [
      historyLine([{ id: 'linter', loadTimeInMilliseconds: 180 }, { id: 'steady', loadTimeInMilliseconds: 400 }]),
      historyLine([
        { evaluationTimeInMilliseconds: 100, id: 'linter', loadTimeInMilliseconds: 2900, onloadTimeInMilliseconds: 2800 },
        { evaluationTimeInMilliseconds: 50, id: 'steady', loadTimeInMilliseconds: 410, onloadTimeInMilliseconds: 360 }
      ]),
      '{"plugins": [{"id": "linter", "loadTimeInMilliseconds": 2',
      'not json\n',
      '42\n',
      '{"time": "no plugins"}\n',
      'null\n',
      historyLine([null, { id: 'broken' }, { evaluationTimeInMilliseconds: 80, id: 'linter', loadTimeInMilliseconds: 200, onloadTimeInMilliseconds: 120 }]),
      historyLine([{ evaluationTimeInMilliseconds: 60, id: 'steady', loadTimeInMilliseconds: 420, onloadTimeInMilliseconds: 360 }])
    ].join('');

    expect(getPluginLoadTimeStatistics(history)).toEqual([
      {
        evaluationTimes: { count: 2, max: 60, median: 55, min: 50 },
        id: 'steady',
        loadTimes: { count: 3, max: 420, median: 410, min: 400 },
        onloadTimes: { count: 2, max: 360, median: 360, min: 360 }
      },
      {
        evaluationTimes: { count: 2, max: 100, median: 90, min: 80 },
        id: 'linter',
        loadTimes: { count: 3, max: 2900, median: 200, min: 180 },
        onloadTimes: { count: 2, max: 2800, median: 1460, min: 120 }
      }
    ]);
  });

  it('should leave the split out for a plugin whose startups never recorded it, and order equal medians by id', () => {
    const history = historyLine([{ id: 'b', loadTimeInMilliseconds: 10 }, { id: 'a', loadTimeInMilliseconds: 10 }]);
    expect(getPluginLoadTimeStatistics(history)).toEqual([
      { evaluationTimes: null, id: 'a', loadTimes: { count: 1, max: 10, median: 10, min: 10 }, onloadTimes: null },
      { evaluationTimes: null, id: 'b', loadTimes: { count: 1, max: 10, median: 10, min: 10 }, onloadTimes: null }
    ]);
    expect(getPluginLoadTimeStatistics('')).toEqual([]);
  });
});
