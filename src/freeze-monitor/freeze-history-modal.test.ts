import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it
} from 'vitest';

import type { FreezeMonitorComponent } from './freeze-monitor-component.ts';
import type { FreezeRecord } from './freeze-monitor.ts';

import { FreezeHistoryModal } from './freeze-history-modal.ts';
import {
  buildFreezeRecordFromLongAnimationFrame,
  FreezeEntryType
} from './freeze-monitor.ts';

interface OpenModalParams {
  readonly entryTypes: readonly FreezeEntryType[];
  readonly records: readonly FreezeRecord[];
  readonly trailFilePath: null | string;
}

function createRecord(startTime: number, duration: number, pluginId = 'known'): FreezeRecord {
  return buildFreezeRecordFromLongAnimationFrame({
    blockingDuration: duration - 100,
    duration,
    scripts: [{ duration: 100, invoker: 'TimerHandler:setTimeout', sourceURL: `plugin:${pluginId}` }],
    startTime
  }, { activity: 'command app:reload ended 3s ago (ran 0s)', timeOrigin: 0 });
}

function openModal(params: OpenModalParams): FreezeHistoryModal {
  const modal = new FreezeHistoryModal({
    app: new App(),
    freezeMonitorComponent: castTo<FreezeMonitorComponent>({
      getHistory: () => params.records,
      getObservedEntryTypes: () => params.entryTypes,
      getPluginName: (pluginId: string) => pluginId === 'known' ? 'Known' : null,
      getTrailFilePath: () => params.trailFilePath
    })
  });
  modal.onOpen();
  return modal;
}

describe('FreezeHistoryModal', () => {
  it('should say when the monitor is not running and there are no freezes', () => {
    const modal = openModal({ entryTypes: [], records: [], trailFilePath: null });

    expect(modal.contentEl.textContent).toContain('The freeze monitor is not running');
    expect(modal.contentEl.textContent).toContain('No freezes yet.');
    expect(modal.contentEl.textContent).not.toContain('The trail');
    expect(modal.contentEl.querySelector('table')).toBeNull();
  });

  it('should say a long task gives the duration only, and name the trail', () => {
    const modal = openModal({ entryTypes: [FreezeEntryType.LongTask], records: [], trailFilePath: '/tmp/freeze-trail.jsonl' });

    expect(modal.contentEl.textContent).toContain('longtask entries, which give the duration only.');
    expect(modal.contentEl.textContent).toContain('/tmp/freeze-trail.jsonl');
  });

  it('should say the freezes of a hidden window come from long tasks where both are reported', () => {
    const both = openModal({ entryTypes: [FreezeEntryType.LongAnimationFrame, FreezeEntryType.LongTask], records: [], trailFilePath: null });
    expect(both.contentEl.textContent).toContain('A hidden window renders no frames, so there the freezes come from longtask entries, which give the duration only, and which Chromium 156 no longer reports there.');

    const framesOnly = openModal({ entryTypes: [FreezeEntryType.LongAnimationFrame], records: [], trailFilePath: null });
    expect(framesOnly.contentEl.textContent).not.toContain('longtask');
  });

  it('should list the freezes newest first, with their attribution', () => {
    const modal = openModal({
      entryTypes: [FreezeEntryType.LongAnimationFrame],
      records: [createRecord(0, 300, 'gone'), createRecord(1000, 1500)],
      trailFilePath: null
    });

    expect(modal.contentEl.textContent).toContain('not plugin code, which shows as Not attributed');
    const rows = [...modal.contentEl.querySelectorAll(':scope tbody tr')].map((row) => [...row.querySelectorAll('td')].slice(1).map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['1.5 s', '1.4 s', 'Not attributed 1.4 s; Known 100 ms (TimerHandler:setTimeout)', 'command app:reload ended 3s ago (ran 0s)'],
      ['300 ms', '200 ms', 'Not attributed 200 ms; gone 100 ms (TimerHandler:setTimeout)', 'command app:reload ended 3s ago (ran 0s)']
    ]);
    expect([...modal.contentEl.querySelectorAll(':scope td code')].map((codeEl) => codeEl.textContent)).toEqual(['Known', 'gone']);
  });
});
