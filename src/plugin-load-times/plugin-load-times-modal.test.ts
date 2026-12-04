import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it
} from 'vitest';

import type { PluginLoadTimesComponent } from './plugin-load-times-component.ts';
import type { StartupReport } from './plugin-load-times.ts';

import { PluginLoadTimesModal } from './plugin-load-times-modal.ts';
import { PluginLoadTimes } from './plugin-load-times.ts';

interface OpenModalOptions {
  readonly historyFilePath?: null | string;
  readonly pluginLoadTimes?: PluginLoadTimes;
  readonly report?: null | StartupReport;
}

const REPORT: StartupReport = {
  appliedDelayInMilliseconds: 0,
  enabledPluginCount: 3,
  obsidianVersion: '1.15.1',
  platform: 'windows',
  plugins: [
    { id: 'beta', loadTimeInMilliseconds: 30, name: 'Beta', version: '2.0.0' },
    { id: 'alpha', loadTimeInMilliseconds: 10, name: 'Alpha', version: '1.0.0' }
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
    expect(getRows(modal)).toEqual([
      ['Beta', '2.0.0', '30 ms', '75%'],
      ['Alpha', '1.0.0', '10 ms', '25%']
    ]);
  });

  it('should name the delays and the plugins that could not be measured', () => {
    const modal = openModal({
      report: { ...REPORT, appliedDelayInMilliseconds: 600, pluginsNotMeasured: [{ id: 'early', name: 'Early' }, { id: 'late', name: 'Late' }] }
    });
    const text = modal.contentEl.textContent;

    expect(text).toContain('The plugin load delays added 600 ms to the time to layout ready.');
    expect(text).toContain('Loaded before this plugin, so not measured: Early, Late.');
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
    pluginLoadTimes.record({ isStartup: true, loadTimeInMilliseconds: 5, pluginId: 'startup', timestamp: 0 });
    pluginLoadTimes.record({ isStartup: false, loadTimeInMilliseconds: 12, pluginId: 'first', timestamp: 0 });
    pluginLoadTimes.record({ isStartup: false, loadTimeInMilliseconds: 34, pluginId: 'second', timestamp: 0 });
    const modal = openModal({ pluginLoadTimes });

    expect(modal.contentEl.textContent).toContain('Loaded since the startup');
    expect(getRows(modal, 1).map((row) => row.slice(1))).toEqual([
      ['SECOND', '34 ms'],
      ['FIRST', '12 ms']
    ]);
  });
});
