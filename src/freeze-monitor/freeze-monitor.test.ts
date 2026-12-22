import {
  describe,
  expect,
  it
} from 'vitest';

import type { FreezeRecord } from './freeze-monitor.ts';

import {
  buildFreezeRecordFromLongAnimationFrame,
  buildFreezeRecordFromLongTask,
  classifyScriptUrl,
  formatFreezeDuration,
  formatFreezeSource,
  formatFreezeStatusBarText,
  formatFreezeTrailLine,
  FreezeEntryType,
  FreezeHistory,
  isValidFreezeThreshold,
  VisibilityHistory
} from './freeze-monitor.ts';

const TIME_ORIGIN = Date.UTC(2026, 11, 8, 12, 0, 0);
const CONTEXT = { activity: 'command app:reload ended 2s ago (ran 0s)', timeOrigin: TIME_ORIGIN };

function getPluginName(pluginId: string): null | string {
  return pluginId === 'known' ? 'Known plugin' : null;
}

function makeRecord(durationInMilliseconds: number): FreezeRecord {
  return buildFreezeRecordFromLongTask({ duration: durationInMilliseconds, startTime: 0 }, CONTEXT);
}

describe('classifyScriptUrl', () => {
  it('should name a plugin script by its id, decoded', () => {
    expect(classifyScriptUrl('plugin:my%20plugin')).toEqual({ kind: 'plugin', pluginId: 'my plugin' });
  });

  it('should keep an id that does not decode', () => {
    expect(classifyScriptUrl('plugin:bad%E0')).toEqual({ kind: 'plugin', pluginId: 'bad%E0' });
  });

  it.each([
    'app://obsidian.md/app.js',
    'http://localhost/app.js',
    'capacitor://localhost/app.js'
  ])('should name Obsidian for %s', (url) => {
    expect(classifyScriptUrl(url)).toEqual({ kind: 'obsidian' });
  });

  it('should keep any other URL', () => {
    expect(classifyScriptUrl('https://example.com/a.js')).toEqual({ kind: 'script', url: 'https://example.com/a.js' });
  });

  it('should leave an empty URL unattributed', () => {
    expect(classifyScriptUrl('')).toEqual({ kind: 'unattributed' });
  });
});

describe('buildFreezeRecordFromLongAnimationFrame', () => {
  it('should group the script time by source, add the unattributed rest and sort by time', () => {
    const record = buildFreezeRecordFromLongAnimationFrame({
      blockingDuration: 250,
      duration: 300,
      scripts: [
        { duration: 40, invoker: 'TimerHandler:setTimeout', sourceURL: 'app://obsidian.md/app.js' },
        { duration: 60, invoker: 'DOMWindow.onclick', sourceURL: 'app://obsidian.md/app.js' },
        { duration: 20, invoker: 'x', sourceURL: 'plugin:known' }
      ],
      startTime: 1500.4
    }, CONTEXT);

    expect(record).toEqual({
      activity: CONTEXT.activity,
      attributions: [
        { durationInMilliseconds: 180, invoker: '', source: { kind: 'unattributed' } },
        { durationInMilliseconds: 100, invoker: 'TimerHandler:setTimeout', source: { kind: 'obsidian' } },
        { durationInMilliseconds: 20, invoker: 'x', source: { kind: 'plugin', pluginId: 'known' } }
      ],
      blockingDurationInMilliseconds: 250,
      durationInMilliseconds: 300,
      entryType: FreezeEntryType.LongAnimationFrame,
      timestamp: TIME_ORIGIN + 1500
    });
  });

  it('should attribute a frame with no scripts entirely as unattributed, as for plugin code', () => {
    const record = buildFreezeRecordFromLongAnimationFrame({ blockingDuration: 150, duration: 200, scripts: [], startTime: 0 }, CONTEXT);
    expect(record.attributions).toEqual([{ durationInMilliseconds: 200, invoker: '', source: { kind: 'unattributed' } }]);
  });

  it('should not add an unattributed share under 50 ms', () => {
    const record = buildFreezeRecordFromLongAnimationFrame({
      blockingDuration: 100,
      duration: 210,
      scripts: [{ duration: 200, invoker: 'i', sourceURL: 'app://obsidian.md/app.js' }],
      startTime: 0
    }, CONTEXT);
    expect(record.attributions).toHaveLength(1);
  });

  it('should merge scripts with the same URL', () => {
    const record = buildFreezeRecordFromLongAnimationFrame({
      blockingDuration: 100,
      duration: 200,
      scripts: [
        { duration: 100, invoker: 'a', sourceURL: 'https://example.com/a.js' },
        { duration: 100, invoker: 'b', sourceURL: 'https://example.com/a.js' }
      ],
      startTime: 0
    }, CONTEXT);
    expect(record.attributions).toEqual([{ durationInMilliseconds: 200, invoker: 'a', source: { kind: 'script', url: 'https://example.com/a.js' } }]);
  });
});

describe('buildFreezeRecordFromLongTask', () => {
  it('should take the duration and count what is over 50 ms as blocking', () => {
    expect(makeRecord(180)).toEqual({
      activity: CONTEXT.activity,
      attributions: [{ durationInMilliseconds: 180, invoker: '', source: { kind: 'unattributed' } }],
      blockingDurationInMilliseconds: 130,
      durationInMilliseconds: 180,
      entryType: FreezeEntryType.LongTask,
      timestamp: TIME_ORIGIN
    });
  });

  it('should never report a negative blocking time', () => {
    expect(makeRecord(30).blockingDurationInMilliseconds).toBe(0);
  });
});

describe('formatFreezeDuration', () => {
  it.each([
    [850.4, '850 ms'],
    [999.6, '1000 ms'],
    [1000, '1.0 s'],
    [1234, '1.2 s']
  ])('should format %d as %s', (milliseconds, expected) => {
    expect(formatFreezeDuration(milliseconds)).toBe(expected);
  });
});

describe('formatFreezeSource', () => {
  it('should format each kind', () => {
    expect(formatFreezeSource({ kind: 'obsidian' }, getPluginName)).toBe('Obsidian');
    expect(formatFreezeSource({ kind: 'plugin', pluginId: 'known' }, getPluginName)).toBe('Known plugin (known)');
    expect(formatFreezeSource({ kind: 'plugin', pluginId: 'gone' }, getPluginName)).toBe('gone');
    expect(formatFreezeSource({ kind: 'script', url: 'u' }, getPluginName)).toBe('u');
    expect(formatFreezeSource({ kind: 'unattributed' }, getPluginName)).toBe('Not attributed');
  });
});

describe('formatFreezeStatusBarText', () => {
  it('should say there are none yet', () => {
    expect(formatFreezeStatusBarText([])).toBe('Freezes: 0');
  });

  it('should give the count and the longest', () => {
    expect(formatFreezeStatusBarText([makeRecord(300), makeRecord(1500), makeRecord(200)])).toBe('Freezes: 3, longest 1.5 s');
  });
});

describe('formatFreezeTrailLine', () => {
  it('should write one JSON object per line, time first', () => {
    const record = buildFreezeRecordFromLongAnimationFrame({
      blockingDuration: 150.04,
      duration: 200.06,
      scripts: [{ duration: 200.06, invoker: 'i', sourceURL: 'plugin:known' }],
      startTime: 0
    }, CONTEXT);
    const line = formatFreezeTrailLine(record, getPluginName);
    expect(line.endsWith('\n')).toBe(true);
    expect(line.startsWith('{"time":"2026-12-08T12:00:00.000Z"')).toBe(true);
    expect(JSON.parse(line)).toEqual({
      activity: CONTEXT.activity,
      attributions: [{ durationInMilliseconds: 200.1, invoker: 'i', source: 'Known plugin (known)' }],
      blockingDurationInMilliseconds: 150,
      durationInMilliseconds: 200.1,
      entryType: 'long-animation-frame',
      time: '2026-12-08T12:00:00.000Z'
    });
  });
});

describe('FreezeHistory', () => {
  it('should keep only the latest records up to its capacity', () => {
    const history = new FreezeHistory(2);
    history.add(makeRecord(100));
    history.add(makeRecord(200));
    history.add(makeRecord(300));
    expect(history.getRecords().map((record) => record.durationInMilliseconds)).toEqual([200, 300]);
  });
});

describe('VisibilityHistory', () => {
  it('should give the state at a time, the initial one before any change', () => {
    const history = new VisibilityHistory(true);
    history.add(100, false);
    history.add(200, true);
    expect(history.isHiddenAt(50)).toBe(true);
    expect(history.isHiddenAt(100)).toBe(false);
    expect(history.isHiddenAt(199)).toBe(false);
    expect(history.isHiddenAt(200)).toBe(true);
  });

  it('should keep only the latest changes, and take an older time as visible', () => {
    const history = new VisibilityHistory(true);
    for (let index = 1; index <= 100; index++) {
      history.add(index, true);
    }
    expect(history.isHiddenAt(0)).toBe(false);
    expect(history.isHiddenAt(1)).toBe(true);
  });
});

describe('isValidFreezeThreshold', () => {
  it.each([
    [50, true],
    [200, true],
    [49, false],
    [100.5, false],
    ['200', false]
  ])('should validate %s as %s', (value, expected) => {
    expect(isValidFreezeThreshold(value)).toBe(expected);
  });
});
