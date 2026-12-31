import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { FreezeProfilerComponent } from '../freeze-profiler/freeze-profiler-component.ts';
import type { FreezeMonitorComponent } from './freeze-monitor-component.ts';
import type { FreezeRecord } from './freeze-monitor.ts';

import { FreezeHistoryModal } from './freeze-history-modal.ts';
import {
  buildFreezeRecordFromLongAnimationFrame,
  FreezeEntryType
} from './freeze-monitor.ts';

interface OpenModalParams {
  readonly entryTypes: readonly FreezeEntryType[];
  readonly freezeProfiler?: FreezeProfilerComponent;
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
      getFreezeProfiler: () => params.freezeProfiler ?? null,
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

  it('should say how the freezes of a hidden window are measured where the heartbeat runs', () => {
    const both = openModal({ entryTypes: [FreezeEntryType.LongAnimationFrame, FreezeEntryType.Heartbeat], records: [], trailFilePath: null });
    expect(both.contentEl.textContent).toContain('A hidden window renders no frames, so there the plugin measures the freezes itself, with a timer.');

    const framesOnly = openModal({ entryTypes: [FreezeEntryType.LongAnimationFrame], records: [], trailFilePath: null });
    expect(framesOnly.contentEl.textContent).not.toContain('hidden window');
  });

  it('should open the freeze profiler\'s details, which name the plugins, only while it runs', () => {
    const openDetails = vi.fn();
    const running = openModal({ entryTypes: [], freezeProfiler: castTo<FreezeProfilerComponent>({ openDetails }), records: [], trailFilePath: null });
    running.contentEl.querySelector('button')?.click();
    expect(openDetails).toHaveBeenCalledOnce();

    expect(openModal({ entryTypes: [], records: [], trailFilePath: null }).contentEl.querySelector('button')).toBeNull();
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
