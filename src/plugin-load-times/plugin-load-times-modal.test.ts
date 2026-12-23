import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it
} from 'vitest';

import type { PluginLoadTimesComponent } from './plugin-load-times-component.ts';
import type {
  PluginLoadTimeStatistics,
  StartupReport
} from './plugin-load-times.ts';

import { PluginLoadTimesModal } from './plugin-load-times-modal.ts';
import { PluginLoadTimes } from './plugin-load-times.ts';

interface OpenModalOptions {
  readonly historyFilePath?: null | string;
  readonly pluginLoadTimes?: PluginLoadTimes;
  readonly report?: null | StartupReport;
  readonly statistics?: null | PluginLoadTimeStatistics[];
}

const REPORT: StartupReport = {
  appliedDelayInMilliseconds: 0,
  cpuProfilePath: null,
  enabledPluginCount: 3,
  obsidianVersion: '1.15.1',
  platform: 'windows',
  plugins: [
    {
      evaluationTimeInMilliseconds: 12,
      id: 'beta',
      loadTimeInMilliseconds: 30,
      mainJsSizeInBytes: 2048,
      name: 'Beta',
      onloadTimeInMilliseconds: 18,
      version: '2.0.0'
    },
    {
      evaluationTimeInMilliseconds: null,
      id: 'alpha',
      loadTimeInMilliseconds: 10,
      mainJsSizeInBytes: null,
      name: 'Alpha',
      onloadTimeInMilliseconds: null,
      version: '1.0.0'
    }
  ],
  pluginsNotMeasured: [],
  pluginsTotalInMilliseconds: 40,
  timestamp: Date.UTC(2026, 10, 27, 9, 30),
  timeToLayoutReadyInMilliseconds: 1234
};

function getRows(modal: PluginLoadTimesModal, tableIndex = 0): (null | string)[][] {
  const table = modal.contentEl.querySelectorAll('table')[tableIndex];
  return [...(table?.querySelectorAll(':scope tbody tr') ?? [])].map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent));
}

function openModal(options: OpenModalOptions = {}): PluginLoadTimesModal {
  const modal = new PluginLoadTimesModal({
    app: new App(),
    pluginLoadTimesComponent: castTo<PluginLoadTimesComponent>({
      getHistoryFilePath: () => options.historyFilePath === undefined ? '/tmp/startup-history.jsonl' : options.historyFilePath,
      getLatestStartupReport: () => options.report === undefined ? REPORT : options.report,
      getPluginLoadTimes: () => options.pluginLoadTimes ?? new PluginLoadTimes(),
      getPluginLoadTimeStatistics: () => options.statistics === undefined ? null : options.statistics,
      getPluginName: (pluginId: string) => pluginId.toUpperCase()
    })
  });
  modal.onOpen();
  return modal;
}

describe('PluginLoadTimesModal', () => {
  it('should list the startup plugins slowest first with their share, and the history file', () => {
    const modal = openModal();
    const text = modal.contentEl.textContent;

    expect(text).toContain('layout ready after 1234 ms, 2 plugins loaded in 40 ms.');
    expect(text).toContain('/tmp/startup-history.jsonl');
    expect(text).not.toContain('plugin load delays added');
    expect(text).toContain('Evaluation is reading and running main.js');
    expect(text).not.toContain('Over the recorded startups');
    expect(getRows(modal)).toEqual([
      ['Beta', '2.0.0', '2 KB', '12 ms', '18 ms', '30 ms', '75%'],
      ['Alpha', '1.0.0', '', '', '', '10 ms', '25%']
    ]);
    expect([...modal.contentEl.querySelectorAll(':scope td code')].map((codeEl) => codeEl.textContent)).toEqual(['Beta', 'Alpha']);
  });

  it('should name the delays and the plugins that could not be measured', () => {
    const modal = openModal({
      report: { ...REPORT, appliedDelayInMilliseconds: 600, pluginsNotMeasured: [{ id: 'early', name: 'Early' }, { id: 'late', name: 'Late' }] }
    });
    const text = modal.contentEl.textContent;

    expect(text).toContain('The plugin load delays added 600 ms to the time to layout ready.');
    expect(text).toContain('Loaded before this plugin, so not measured: Early, Late.');
  });

  it('should name where the CPU profile of a profiled startup was saved', () => {
    const modal = openModal({ report: { ...REPORT, cpuProfilePath: '/tmp/startup-cpu-profile.cpuprofile' } });
    const text = modal.contentEl.textContent;

    expect(text).toContain('This startup was profiled from the load of this plugin to layout ready. The CPU profile is /tmp/startup-cpu-profile.cpuprofile;');
    expect(text).toContain('Show the last CPU profile');
  });

  it('should say nothing of a CPU profile when the startup was not profiled', () => {
    expect(openModal().contentEl.textContent).not.toContain('This startup was profiled');
  });

  it('should say how to measure a startup when none was measured, and leave the history out on mobile', () => {
    const modal = openModal({ historyFilePath: null, report: null });
    const text = modal.contentEl.textContent;

    expect(text).toContain('No startup was measured.');
    expect(text).not.toContain('startup-history.jsonl');
    expect(modal.contentEl.querySelector('table')).toBeNull();
  });

  it('should leave the table out when no plugin loaded after it at startup', () => {
    const modal = openModal({ report: { ...REPORT, plugins: [], pluginsTotalInMilliseconds: 0 } });
    expect(modal.contentEl.querySelector('table')).toBeNull();
  });

  it('should list the plugins loaded since the startup, newest first', () => {
    const pluginLoadTimes = new PluginLoadTimes();
    pluginLoadTimes.record({ evaluationTimeInMilliseconds: null, isStartup: true, loadTimeInMilliseconds: 5, pluginId: 'startup', timestamp: 0 });
    pluginLoadTimes.record({ evaluationTimeInMilliseconds: null, isStartup: false, loadTimeInMilliseconds: 12, pluginId: 'first', timestamp: 0 });
    pluginLoadTimes.record({ evaluationTimeInMilliseconds: 4, isStartup: false, loadTimeInMilliseconds: 34, pluginId: 'second', timestamp: 0 });
    const modal = openModal({ pluginLoadTimes });

    expect(modal.contentEl.textContent).toContain('Loaded since the startup');
    expect(getRows(modal, 1).map((row) => row.slice(1))).toEqual([
      ['SECOND', '4 ms', '30 ms', '34 ms'],
      ['FIRST', '', '', '12 ms']
    ]);
    expect([...modal.contentEl.querySelectorAll(':scope td code')].map((codeEl) => codeEl.textContent)).toEqual(['Beta', 'Alpha', 'SECOND', 'FIRST']);
  });

  it('should list min, median and max per plugin over the recorded startups', () => {
    const modal = openModal({
      statistics: [
        {
          evaluationTimes: { count: 2, max: 100, median: 90, min: 80 },
          id: 'linter',
          loadTimes: { count: 3, max: 2900, median: 200, min: 180 },
          onloadTimes: { count: 2, max: 2800, median: 1460, min: 120 }
        },
        { evaluationTimes: null, id: 'old', loadTimes: { count: 1, max: 10, median: 10, min: 10 }, onloadTimes: null }
      ]
    });

    expect(modal.contentEl.textContent).toContain('Over the recorded startups');
    expect(getRows(modal, 1)).toEqual([
      ['LINTER', '3', '180 ms', '200 ms', '2900 ms', '90 ms', '1460 ms'],
      ['OLD', '1', '10 ms', '10 ms', '10 ms', '', '']
    ]);
    expect([...modal.contentEl.querySelectorAll(':scope td code')].map((codeEl) => codeEl.textContent)).toEqual(['Beta', 'Alpha', 'LINTER', 'OLD']);
  });

  it('should leave the statistics out when the history is empty', () => {
    const modal = openModal({ statistics: [] });
    expect(modal.contentEl.textContent).not.toContain('Over the recorded startups');
  });
});
