import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type {
  BlockedTimeTotals,
  FreezeProfileRecord
} from './freeze-blame.ts';
import type {
  FreezeProfilerComponent,
  FreezeProfilerOverhead
} from './freeze-profiler-component.ts';

import { FreezeProfileModal } from './freeze-profile-modal.ts';

interface OpenModalParams {
  readonly isRunning?: boolean;
  readonly noticeLines?: readonly string[];
  readonly overhead?: FreezeProfilerOverhead;
  readonly records?: readonly FreezeProfileRecord[];
  readonly stretchedSegmentDuration?: number;
  readonly totals?: BlockedTimeTotals;
}

const PLUGIN = { kind: 'plugin', pluginId: 'blocky' } as const;

const RECORD: FreezeProfileRecord = {
  activity: 'command app:reload ended 3s ago (ran 0s)',
  analysis: {
    blockedTimeInMilliseconds: 2000,
    durationInMilliseconds: 10_000,
    freezes: [{ credits: [{ culprit: PLUGIN, timeInMilliseconds: 2000 }], durationInMilliseconds: 2000, startOffsetInMilliseconds: 0 }],
    garbageCollectionInMilliseconds: 0,
    shares: [{ culprit: PLUGIN, garbageCollectionInMilliseconds: 0, heaviestStack: ['block plugin:blocky', 'tick app.js:1'], ownTimeInMilliseconds: 2000 }]
  },
  hadKeepAlive: true,
  ownTimeInMilliseconds: 40,
  profileFilePath: '/tmp/freeze-profile.cpuprofile',
  timestamp: Date.UTC(2026, 11, 14, 16, 0, 0),
  unrecordedGapInMilliseconds: 0,
  waitInMilliseconds: 0
};

const NO_OVERHEAD: FreezeProfilerOverhead = {
  ownTimeInMilliseconds: 0,
  recordedInMilliseconds: 0,
  segmentCount: 0,
  unrecordedInMilliseconds: 0,
  waitInMilliseconds: 0
};

interface OpenedModal {
  readonly copyReport: ReturnType<typeof vi.fn>;
  readonly modal: FreezeProfileModal;
}

function openModal(params: OpenModalParams = {}): OpenedModal {
  const copyReport = vi.fn(() => noopAsync());
  const modal = new FreezeProfileModal({
    app: new App(),
    freezeProfilerComponent: castTo<FreezeProfilerComponent>({
      copyReport,
      getOverhead: () => params.overhead ?? NO_OVERHEAD,
      getPluginName: (pluginId: string) => pluginId === 'blocky' ? 'Blocky' : null,
      getRecords: () => params.records ?? [],
      getStretchedSegmentDuration: () => params.stretchedSegmentDuration ?? null,
      getTotals: () => params.totals ?? { blockedTimeInMilliseconds: 0, culprits: [] },
      getWindowInMilliseconds: () => 60_000,
      isRunning: () => params.isRunning ?? true,
      renderNoticeHistory: (containerEl: HTMLElement): void => {
        for (const text of params.noticeLines ?? []) {
          containerEl.createDiv({ text });
        }
      }
    })
  });
  modal.onOpen();
  return { copyReport, modal };
}

describe('FreezeProfileModal', () => {
  it('should say when nothing is recorded yet, or the profiler is not running', () => {
    expect(openModal().modal.contentEl.textContent).toContain('No freezes recorded yet.');
    expect(openModal({ isRunning: false }).modal.contentEl.textContent).toContain('The freeze profiler is not running');
    expect(openModal().modal.contentEl.querySelector('ul')).toBeNull();
    expect(openModal().modal.contentEl.textContent).toContain('0.00% of the time');
  });

  it('should keep what the notices said, once there was one', () => {
    expect(openModal().modal.contentEl.textContent).not.toContain('Named in a notice');

    const { contentEl } = openModal({ noticeLines: ['Blocky blocked the window'] }).modal;
    expect(contentEl.textContent).toContain('Named in a notice since the plugin loaded:');
    expect(contentEl.querySelector('.advanced-debug-mode-freeze-notices')?.textContent).toBe('Blocky blocked the window');
  });

  it('should say that segments are stretched, and why', () => {
    expect(openModal().modal.contentEl.textContent).not.toContain('DevTools');
    expect(openModal({ stretchedSegmentDuration: 165_000 }).modal.contentEl.textContent).toContain('While DevTools is open, each new segment blocks the window');
    expect(openModal({ stretchedSegmentDuration: 165_000 }).modal.contentEl.textContent).toContain('the current segment lasts up to 165 s');
  });

  it('should list the totals, the cost and each segment with its stacks', () => {
    const { copyReport, modal } = openModal({
      overhead: { ownTimeInMilliseconds: 80, recordedInMilliseconds: 20_000, segmentCount: 2, unrecordedInMilliseconds: 1.2, waitInMilliseconds: 3400 },
      records: [RECORD, { ...RECORD, activity: '', profileFilePath: null }],
      totals: { blockedTimeInMilliseconds: 4000, culprits: [{ culprit: PLUGIN, timeInMilliseconds: 4000 }] }
    });
    const text = modal.contentEl.textContent;

    expect(text).toContain('Blocked for 4.0 of the last 60 s.');
    expect(text).toContain('Blocky: 4.0 s');
    expect(text).not.toContain('(blocky)');
    expect(modal.contentEl.querySelector(':scope li code')?.textContent).toBe('Blocky');
    expect(modal.contentEl.querySelector(':scope summary code')?.textContent).toBe('Blocky');
    expect(text).toContain('The profiler\'s own cost: 80 ms over 2 segment(s) of 20 s, 0.40% of the time');
    expect(text).toContain('waited 3.4 s for the window to finish other code, which costs nothing. Not recorded between segments: 1 ms.');
    expect(modal.contentEl.querySelectorAll('h4')).toHaveLength(2);
    expect(modal.contentEl.querySelector('summary')?.textContent).toBe('Blocky 2 s, 100%');
    expect(modal.contentEl.querySelector('pre')?.textContent).toBe('at block plugin:blocky\nat tick app.js:1');
    expect(text.match(/Last activity/g)).toHaveLength(1);
    expect(text.match(/\/tmp\/freeze-profile\.cpuprofile/g)).toHaveLength(1);

    modal.contentEl.querySelector('button')?.click();
    expect(copyReport).toHaveBeenCalledOnce();
  });
});
