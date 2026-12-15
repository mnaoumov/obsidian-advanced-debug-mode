import {
  describe,
  expect,
  it
} from 'vitest';

import type {
  CpuProfile,
  CpuProfileNode
} from '../cpu-profile/cpu-profile.ts';

import {
  analyzeFreezeSegment,
  formatStackFrame,
  getFreezeCulpritKey
} from './freeze-profile.ts';

const OWN = 'advanced-debug-mode';

// One sample per entry, each `stepInMicroseconds` long: the node id it landed in.
function buildProfile(nodes: readonly CpuProfileNode[], samples: readonly number[]): CpuProfile {
  const stepInMicroseconds = 5000;
  return {
    endTime: samples.length * stepInMicroseconds,
    nodes,
    samples,
    startTime: 0,
    timeDeltas: samples.map((_sample, index) => index === 0 ? 0 : stepInMicroseconds)
  };
}

function pluginUrl(pluginId: string): string {
  return `app://obsidian.md/_plugin/abc/${pluginId}?id=${pluginId}`;
}

function repeat(nodeId: number, count: number): number[] {
  return Array.from({ length: count }, () => nodeId);
}

// 1 root; 2 idle; 3 program; 4 GC; 5 Obsidian event dispatch -> 6 plugin A handler -> 7 Obsidian API -> 8 builtin;
// 9 Obsidian -> 10 this plugin's wrapper -> 11 Obsidian callback; 12 this plugin's own code; 13 plugin B wrapper ->
// 14 plugin C function; 15 other script.
const NODES: CpuProfileNode[] = [
  { callFrame: { functionName: '(root)', url: '' }, children: [2, 3, 4, 5, 9, 12, 13, 15], id: 1 },
  { callFrame: { functionName: '(idle)', url: '' }, id: 2 },
  { callFrame: { functionName: '(program)', url: '' }, id: 3 },
  { callFrame: { functionName: '(garbage collector)', url: '' }, id: 4 },
  { callFrame: { functionName: 'trigger', lineNumber: 9, url: 'app://obsidian.md/app.js' }, children: [6], id: 5 },
  { callFrame: { functionName: 'onRename', lineNumber: 41, url: pluginUrl('plugin-a') }, children: [7], id: 6 },
  { callFrame: { functionName: 'getFileCache', lineNumber: 99, url: 'app://obsidian.md/app.js' }, children: [8], id: 7 },
  { callFrame: { functionName: 'JSON.parse', url: '' }, id: 8 },
  { callFrame: { functionName: 'tick', url: 'app://obsidian.md/app.js' }, children: [10], id: 9 },
  { callFrame: { functionName: 'wrapper', url: pluginUrl(OWN) }, children: [11], id: 10 },
  { callFrame: { functionName: 'layout', url: 'app://obsidian.md/app.js' }, id: 11 },
  { callFrame: { functionName: 'analyze', url: pluginUrl(OWN) }, id: 12 },
  { callFrame: { functionName: 'patched', url: pluginUrl('plugin-b') }, children: [14], id: 13 },
  { callFrame: { functionName: '', url: pluginUrl('plugin-c') }, id: 14 },
  { callFrame: { functionName: 'x', url: 'https://example.com/x.js' }, id: 15 }
];

describe('analyzeFreezeSegment', () => {
  it('should find a freeze, charge it to the innermost plugin and give its heaviest stack', () => {
    // 100 ms idle, 300 ms in plugin A (through the Obsidian API and a builtin), 100 ms idle.
    const profile = buildProfile(NODES, [...repeat(2, 20), ...repeat(8, 40), ...repeat(7, 20), ...repeat(2, 20)]);

    const analysis = analyzeFreezeSegment(profile, { ownPluginId: OWN, thresholdInMilliseconds: 200 });

    expect(analysis.durationInMilliseconds).toBe(500);
    expect(analysis.freezes).toHaveLength(1);
    expect(analysis.freezes[0]).toMatchObject({ durationInMilliseconds: 300, startOffsetInMilliseconds: 100 });
    expect(analysis.blockedTimeInMilliseconds).toBe(300);
    expect(analysis.shares).toHaveLength(1);
    expect(analysis.shares[0]).toEqual({
      culprit: { kind: 'plugin', pluginId: 'plugin-a' },
      garbageCollectionInMilliseconds: 0,
      heaviestStack: ['JSON.parse (native)', 'getFileCache app.js:100', 'onRename plugin:plugin-a:42', 'trigger app.js:10'],
      ownTimeInMilliseconds: 300
    });
  });

  it('should ignore runs under the threshold and treat (program) as the end of a run', () => {
    const profile = buildProfile(NODES, [...repeat(8, 30), ...repeat(3, 1), ...repeat(8, 30), ...repeat(2, 5)]);

    const analysis = analyzeFreezeSegment(profile, { ownPluginId: OWN, thresholdInMilliseconds: 200 });

    expect(analysis.freezes).toEqual([]);
    expect(analysis.shares).toEqual([]);
    expect(analysis.blockedTimeInMilliseconds).toBe(0);
  });

  it('should charge garbage collection to the culprit that led the freeze', () => {
    const profile = buildProfile(NODES, [...repeat(8, 40), ...repeat(4, 20), ...repeat(15, 10), ...repeat(2, 1)]);

    const analysis = analyzeFreezeSegment(profile, { ownPluginId: OWN, thresholdInMilliseconds: 200 });

    expect(analysis.garbageCollectionInMilliseconds).toBe(100);
    expect(analysis.shares.map((share) => [getFreezeCulpritKey(share.culprit), share.ownTimeInMilliseconds, share.garbageCollectionInMilliseconds])).toEqual([
      ['plugin:plugin-a', 200, 100],
      ['other', 50, 0]
    ]);
    expect(analysis.freezes[0]?.credits).toEqual([
      { culprit: { kind: 'plugin', pluginId: 'plugin-a' }, timeInMilliseconds: 300 },
      { culprit: { kind: 'other' }, timeInMilliseconds: 50 }
    ]);
  });

  it('should show garbage collection alone when a freeze has nothing else', () => {
    const profile = buildProfile(NODES, [...repeat(4, 60), ...repeat(2, 1)]);

    const analysis = analyzeFreezeSegment(profile, { ownPluginId: OWN, thresholdInMilliseconds: 200 });

    expect(analysis.shares).toEqual([{ culprit: { kind: 'garbageCollector' }, garbageCollectionInMilliseconds: 0, heaviestStack: [], ownTimeInMilliseconds: 300 }]);
    expect(analysis.freezes[0]?.credits).toEqual([{ culprit: { kind: 'garbageCollector' }, timeInMilliseconds: 300 }]);
  });

  it('should skip the own plugin\'s wrappers but charge its own leaf time to it', () => {
    const profile = buildProfile(NODES, [...repeat(11, 40), ...repeat(12, 20), ...repeat(2, 1)]);

    const analysis = analyzeFreezeSegment(profile, { ownPluginId: OWN, thresholdInMilliseconds: 200 });

    expect(analysis.shares.map((share) => [getFreezeCulpritKey(share.culprit), share.ownTimeInMilliseconds])).toEqual([
      ['obsidian', 200],
      [`plugin:${OWN}`, 100]
    ]);
  });

  it('should not charge a plugin that wraps another plugin\'s function', () => {
    const profile = buildProfile(NODES, [...repeat(14, 60)]);

    const analysis = analyzeFreezeSegment(profile, { ownPluginId: OWN, thresholdInMilliseconds: 200 });

    expect(analysis.shares.map((share) => getFreezeCulpritKey(share.culprit))).toEqual(['plugin:plugin-c']);
    expect(analysis.shares[0]?.heaviestStack).toEqual(['(anonymous) plugin:plugin-c', 'patched plugin:plugin-b']);
  });

  it('should read an empty profile and an unknown node as no freeze', () => {
    expect(analyzeFreezeSegment({ endTime: 0, nodes: [], startTime: 0 }, { ownPluginId: OWN, thresholdInMilliseconds: 200 }).freezes).toEqual([]);
    expect(analyzeFreezeSegment(buildProfile(NODES, repeat(99, 100)), { ownPluginId: OWN, thresholdInMilliseconds: 200 }).freezes).toEqual([]);
  });

  it('should read a profile without time deltas as samples at the start, the last one lasting to the end', () => {
    const profile: CpuProfile = { endTime: 300_000, nodes: NODES, samples: [8, 8], startTime: 0 };

    const analysis = analyzeFreezeSegment(profile, { ownPluginId: OWN, thresholdInMilliseconds: 200 });

    expect(analysis.freezes[0]?.durationInMilliseconds).toBe(300);
  });

  it('should charge a builtin with no scripted caller to other scripts', () => {
    const nodes: CpuProfileNode[] = [
      { callFrame: { functionName: '(root)', url: '' }, children: [2], id: 1 },
      { callFrame: { functionName: 'setTimeout', url: '' }, id: 2 }
    ];

    const analysis = analyzeFreezeSegment(buildProfile(nodes, repeat(2, 60)), { ownPluginId: OWN, thresholdInMilliseconds: 200 });

    expect(analysis.shares[0]?.culprit).toEqual({ kind: 'other' });
  });
});

describe('formatStackFrame', () => {
  it('should format scripts, builtins and anonymous functions', () => {
    expect(formatStackFrame({ functionName: 'f', lineNumber: 0, url: 'app://obsidian.md/app.js' })).toBe('f app.js:1');
    expect(formatStackFrame({ functionName: 'f', url: 'https://example.com/a.js' })).toBe('f https://example.com/a.js');
    expect(formatStackFrame({ functionName: '', url: '' })).toBe('(anonymous) (native)');
    expect(formatStackFrame({ functionName: 'f', url: 'app://obsidian.md/_plugin/abc/x?id=%E0%A4%A' })).toBe('f plugin:%E0%A4%A');
    expect(formatStackFrame({ functionName: 'f', url: 'app://obsidian.md/_plugin/abc/x?id=my%20plugin' })).toBe('f plugin:my plugin');
  });
});
