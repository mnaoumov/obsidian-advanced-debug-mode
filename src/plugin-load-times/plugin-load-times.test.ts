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
  formatMilliseconds,
  formatStartupHistoryLine,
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
    enabledPluginCount: 4,
    getManifest: (pluginId) => manifests[pluginId] ?? null,
    loadTimes,
    obsidianVersion: '1.15.1',
    platform: 'windows',
    pluginIdsNotMeasured,
    timestamp: TIMESTAMP,
    timeToLayoutReadyInMilliseconds: 1234.56
  });
}

function loadTime(pluginId: string, loadTimeInMilliseconds: number, isStartup = true): PluginLoadTime {
  return { isStartup, loadTimeInMilliseconds, pluginId, timestamp: TIMESTAMP };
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
      { id: 'beta', loadTimeInMilliseconds: 30, name: 'Beta', version: '2.0.0' },
      { id: 'unknown', loadTimeInMilliseconds: 20, name: 'unknown', version: '' },
      { id: 'alpha', loadTimeInMilliseconds: 10, name: 'Alpha', version: '1.0.0' }
    ]);
    expect(report.pluginsTotalInMilliseconds).toBe(60);
    expect(report.pluginsNotMeasured).toEqual([{ id: 'early', name: 'Early' }, { id: 'no-manifest', name: 'no-manifest' }]);
    expect(report.timeToLayoutReadyInMilliseconds).toBe(1234.56);
  });

  it('should keep only the last load of a plugin loaded twice, and order ties by name', () => {
    const report = buildReport([loadTime('beta', 99), loadTime('beta', 10), loadTime('alpha', 10)]);
    expect(report.plugins.map((plugin) => plugin.id)).toEqual(['alpha', 'beta']);
    expect(report.pluginsTotalInMilliseconds).toBe(20);
  });
});

describe('formatStartupHistoryLine', () => {
  it('should write one JSON object ending in a newline, rounded to a tenth of a millisecond', () => {
    const line = formatStartupHistoryLine(buildReport([loadTime('alpha', 10.04), loadTime('beta', 30.06)], ['early']));

    expect(line.endsWith('\n')).toBe(true);
    expect(line.indexOf('\n')).toBe(line.length - 1);
    expect(JSON.parse(line)).toEqual({
      appliedDelayInMilliseconds: 500,
      enabledPluginCount: 4,
      obsidianVersion: '1.15.1',
      platform: 'windows',
      plugins: [
        { id: 'beta', loadTimeInMilliseconds: 30.1, version: '2.0.0' },
        { id: 'alpha', loadTimeInMilliseconds: 10, version: '1.0.0' }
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
