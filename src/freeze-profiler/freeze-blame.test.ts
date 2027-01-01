import {
  describe,
  expect,
  it
} from 'vitest';

import type { FreezeProfileRecord } from './freeze-blame.ts';
import type {
  FreezeCulpritShare,
  FreezeSegmentAnalysis
} from './freeze-profile.ts';

import {
  appendFreezeCulprit,
  appendShare,
  BlockedNoticeLog,
  BlockedTimeWindow,
  formatFreezeCulprit,
  formatFreezeProfileReport,
  formatFreezeProfileSummary,
  formatFreezeProfileTrailLine,
  formatShare,
  NoticeCooldown
} from './freeze-blame.ts';

const START = Date.UTC(2026, 11, 14, 16, 0, 0);
const PLUGIN = { kind: 'plugin', pluginId: 'vault-caretaker' } as const;

function getCodeTexts(element: HTMLElement): string[] {
  return [...element.querySelectorAll('code')].map((codeEl) => codeEl.textContent);
}

function getPluginName(pluginId: string): null | string {
  return pluginId === 'vault-caretaker' ? 'Vault Caretaker' : null;
}

function renderLines(log: BlockedNoticeLog, containerEl = createDiv()): string[] {
  log.renderLines(containerEl, 60_000, getPluginName);
  return [...containerEl.children].map((lineEl) => lineEl.textContent);
}

const SHARE: FreezeCulpritShare = {
  culprit: PLUGIN,
  garbageCollectionInMilliseconds: 1200,
  heaviestStack: ['walk plugin:vault-caretaker:10', 'run app.js:5'],
  ownTimeInMilliseconds: 6200
};

const ANALYSIS: FreezeSegmentAnalysis = {
  blockedTimeInMilliseconds: 8000,
  durationInMilliseconds: 10_000,
  freezes: [
    { credits: [{ culprit: PLUGIN, timeInMilliseconds: 5000 }], durationInMilliseconds: 5000, startOffsetInMilliseconds: 1000 },
    { credits: [{ culprit: PLUGIN, timeInMilliseconds: 2400 }, { culprit: { kind: 'obsidian' }, timeInMilliseconds: 600 }], durationInMilliseconds: 3000, startOffsetInMilliseconds: 7000 }
  ],
  garbageCollectionInMilliseconds: 1200,
  shares: [SHARE, { culprit: { kind: 'obsidian' }, garbageCollectionInMilliseconds: 0, heaviestStack: [], ownTimeInMilliseconds: 600 }]
};

const RECORD: FreezeProfileRecord = {
  activity: 'command app:reload ended 3s ago (ran 0s)',
  analysis: ANALYSIS,
  hadKeepAlive: false,
  ownTimeInMilliseconds: 42.345,
  profileFilePath: '/tmp/freeze-profile.cpuprofile',
  timestamp: START,
  unrecordedGapInMilliseconds: 0.42,
  waitInMilliseconds: 1500
};

describe('BlockedTimeWindow', () => {
  it('should sum the freezes per culprit over the window and drop the older ones', () => {
    const window = new BlockedTimeWindow(60_000);
    window.add(START, ANALYSIS);

    expect(window.getTotals(START + 10_000)).toEqual({
      blockedTimeInMilliseconds: 8000,
      culprits: [
        { culprit: PLUGIN, timeInMilliseconds: 7400 },
        { culprit: { kind: 'obsidian' }, timeInMilliseconds: 600 }
      ]
    });

    // The first freeze started at +1 s, so at +61.5 s only the second one is left.
    expect(window.getTotals(START + 61_500).blockedTimeInMilliseconds).toBe(3000);
    expect(window.getTotals(START + 70_000)).toEqual({ blockedTimeInMilliseconds: 0, culprits: [] });

    // An earlier time still gives what it held then, without what came after it.
    expect(window.getTotals(START + 6000).blockedTimeInMilliseconds).toBe(5000);

    window.add(START + 70_000, { ...ANALYSIS, freezes: [] });
    expect(window.getTotals(START + 6000).blockedTimeInMilliseconds).toBe(0);
  });

  it('should never report more than the window', () => {
    const window = new BlockedTimeWindow(1000);
    window.add(START, ANALYSIS);

    expect(window.getTotals(START + 7000)).toEqual({
      blockedTimeInMilliseconds: 1000,
      culprits: [
        { culprit: PLUGIN, timeInMilliseconds: 1000 },
        { culprit: { kind: 'obsidian' }, timeInMilliseconds: 600 }
      ]
    });
  });
});

describe('BlockedNoticeLog', () => {
  const MINUTE = 60_000;

  it('should give a line per culprit, the latest first, and count a repeated one', () => {
    const log = new BlockedNoticeLog();
    log.add({ culprit: PLUGIN, timeInMilliseconds: 38_000 }, START);
    log.add({ culprit: { kind: 'obsidian' }, timeInMilliseconds: 12_000 }, START + MINUTE);
    const containerEl = createDiv();
    expect(renderLines(log, containerEl)).toEqual([
      `${new Date(START + MINUTE).toLocaleTimeString()}: Obsidian blocked the window for 12 of the last 60 s.`,
      `${new Date(START).toLocaleTimeString()}: Vault Caretaker blocked the window for 38 of the last 60 s.`
    ]);

    log.add({ culprit: PLUGIN, timeInMilliseconds: 20_000 }, START + 2 * MINUTE);
    // Rendered into the same element, so the old lines are replaced.
    expect(renderLines(log, containerEl)).toEqual([
      `${new Date(START + 2 * MINUTE).toLocaleTimeString()}: Vault Caretaker blocked the window for 20 of the last 60 s. Named 2 times since ${new Date(START).toLocaleTimeString()}.`,
      `${new Date(START + MINUTE).toLocaleTimeString()}: Obsidian blocked the window for 12 of the last 60 s.`
    ]);
    expect(getCodeTexts(containerEl)).toEqual(['Vault Caretaker']);
  });

  it('should give a time that is not a whole number of seconds one digit', () => {
    const log = new BlockedNoticeLog();
    log.add({ culprit: PLUGIN, timeInMilliseconds: 12_345 }, START);
    expect(renderLines(log)[0]).toContain('Vault Caretaker blocked the window for 12.3 of the last 60 s.');
  });

  it('should count the culprits past the latest five', () => {
    const log = new BlockedNoticeLog();
    for (let index = 0; index < 7; index++) {
      log.add({ culprit: { kind: 'plugin', pluginId: `plugin-${String(index)}` }, timeInMilliseconds: 10_000 }, START);
    }
    const lines = renderLines(log);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain('plugin-6');
    expect(lines[5]).toBe('And 2 more before.');
  });
});

describe('NoticeCooldown', () => {
  it('should let a culprit through once per cooldown, each culprit on its own', () => {
    const cooldown = new NoticeCooldown(() => 600_000);

    expect(cooldown.tryTake(PLUGIN, START)).toBe(true);
    expect(cooldown.tryTake(PLUGIN, START + 599_999)).toBe(false);
    expect(cooldown.tryTake({ kind: 'obsidian' }, START + 1)).toBe(true);
    expect(cooldown.tryTake(PLUGIN, START + 600_000)).toBe(true);
  });
});

describe('formatFreezeCulprit', () => {
  it('should name each kind', () => {
    expect(formatFreezeCulprit(PLUGIN, getPluginName)).toBe('Vault Caretaker (vault-caretaker)');
    expect(formatFreezeCulprit({ kind: 'plugin', pluginId: 'gone' }, getPluginName)).toBe('gone');
    expect(formatFreezeCulprit({ kind: 'obsidian' }, getPluginName)).toBe('Obsidian');
    expect(formatFreezeCulprit({ kind: 'garbageCollector' }, getPluginName)).toBe('Garbage collection');
    expect(formatFreezeCulprit({ kind: 'other' }, getPluginName)).toBe('Other scripts');
  });
});

describe('appendFreezeCulprit', () => {
  it('should show a plugin as code, by its id only when it has no name, and the rest as text', () => {
    const element = createDiv();
    appendFreezeCulprit(element, PLUGIN, getPluginName);
    element.appendText(' ');
    appendFreezeCulprit(element, { kind: 'plugin', pluginId: 'gone' }, getPluginName);
    element.appendText(' ');
    appendFreezeCulprit(element, { kind: 'obsidian' }, getPluginName);
    element.appendText(' ');
    appendFreezeCulprit(element, { kind: 'garbageCollector' }, getPluginName);
    element.appendText(' ');
    appendFreezeCulprit(element, { kind: 'other' }, getPluginName);

    expect(getCodeTexts(element)).toEqual(['Vault Caretaker', 'gone']);
    expect(element.textContent).toBe('Vault Caretaker gone Obsidian Garbage collection Other scripts');
  });
});

describe('appendShare', () => {
  it('should give the plugin as code and the same numbers as the plain text', () => {
    const element = createDiv();
    appendShare(element, SHARE, 8000, getPluginName);

    expect(getCodeTexts(element)).toEqual(['Vault Caretaker']);
    expect(element.textContent).toBe('Vault Caretaker 7.4 s, 93% (garbage collection 1.2 s)');
  });
});

describe('formatShare', () => {
  it('should give the time, the share and the garbage collection', () => {
    expect(formatShare(SHARE, 8000, getPluginName)).toBe('Vault Caretaker (vault-caretaker) 7.4 s, 93% (garbage collection 1.2 s)');
    expect(formatShare({ ...SHARE, garbageCollectionInMilliseconds: 0 }, 0, getPluginName)).toBe('Vault Caretaker (vault-caretaker) 6.2 s, 0%');
    expect(formatShare({ culprit: { kind: 'garbageCollector' }, garbageCollectionInMilliseconds: 5, heaviestStack: [], ownTimeInMilliseconds: 1000 }, 1005, getPluginName)).toBe(
      'Garbage collection 1.0 s, 100%'
    );
  });
});

describe('formatFreezeProfileSummary', () => {
  it('should sum up a segment', () => {
    expect(formatFreezeProfileSummary(RECORD)).toBe(
      `${new Date(START).toLocaleTimeString()}: blocked 8 of 10 s in 2 freeze(s), the longest 5 s; garbage collection 1.2 s.`
    );
  });
});

describe('formatFreezeProfileTrailLine', () => {
  it('should write one JSON line', () => {
    const line = formatFreezeProfileTrailLine(RECORD, getPluginName);

    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual({
      activity: 'command app:reload ended 3s ago (ran 0s)',
      blockedTimeInMilliseconds: 8000,
      entryType: 'cpu-profile',
      freezeCount: 2,
      garbageCollectionInMilliseconds: 1200,
      hadKeepAlive: false,
      longestFreezeInMilliseconds: 5000,
      profileFilePath: '/tmp/freeze-profile.cpuprofile',
      profilerOwnTimeInMilliseconds: 42.3,
      profilerWaitInMilliseconds: 1500,
      segmentDurationInMilliseconds: 10_000,
      shares: [
        { garbageCollectionInMilliseconds: 1200, heaviestStack: SHARE.heaviestStack, ownTimeInMilliseconds: 6200, source: 'Vault Caretaker (vault-caretaker)' },
        { garbageCollectionInMilliseconds: 0, heaviestStack: [], ownTimeInMilliseconds: 600, source: 'Obsidian' }
      ],
      time: '2026-12-14T16:00:00.000Z',
      unrecordedGapInMilliseconds: 0.4
    });
  });
});

describe('formatFreezeProfileReport', () => {
  it('should list the totals and each segment with its stacks', () => {
    const report = formatFreezeProfileReport(
      { blockedTimeInMilliseconds: 8000, culprits: [{ culprit: PLUGIN, timeInMilliseconds: 7400 }] },
      60_000,
      [RECORD, { ...RECORD, activity: '', profileFilePath: null }],
      getPluginName
    );

    expect(report.split('\n')).toEqual([
      'Blocked for 8 of the last 60 s.',
      '- Vault Caretaker (vault-caretaker): 7.4 s',
      '',
      formatFreezeProfileSummary(RECORD),
      '- Vault Caretaker (vault-caretaker) 7.4 s, 93% (garbage collection 1.2 s)',
      '    at walk plugin:vault-caretaker:10',
      '    at run app.js:5',
      '- Obsidian 0.6 s, 8%',
      'Last activity: command app:reload ended 3s ago (ran 0s)',
      'Profile: /tmp/freeze-profile.cpuprofile',
      '',
      formatFreezeProfileSummary(RECORD),
      '- Vault Caretaker (vault-caretaker) 7.4 s, 93% (garbage collection 1.2 s)',
      '    at walk plugin:vault-caretaker:10',
      '    at run app.js:5',
      '- Obsidian 0.6 s, 8%'
    ]);
  });
});
