import {
  describe,
  expect,
  it
} from 'vitest';

import type {
  CpuProfile,
  CpuProfileNode
} from './cpu-profile.ts';

import {
  classifyCallFrame,
  getCpuProfileFileName,
  getSampleDurations,
  getStartupCpuProfileFileName,
  summarizeCpuProfile
} from './cpu-profile.ts';

const LINTER_URL = `app://obsidian.md/_plugin/f6fecf32a919bf3a/${encodeURIComponent('.obsidian/plugins/obsidian-linter')}?id=obsidian-linter`;
const DATAVIEW_URL = 'plugin:dataview';
const APP_URL = 'app://obsidian.md/app.js';

function node(id: number, functionName: string, url: string, children: number[] = []): CpuProfileNode {
  return { callFrame: { functionName, url }, children, id };
}

describe('classifyCallFrame', () => {
  it('should name a plugin by either loader', () => {
    expect(classifyCallFrame({ functionName: 'onload', url: LINTER_URL })).toEqual({ kind: 'plugin', pluginId: 'obsidian-linter' });
    expect(classifyCallFrame({ functionName: 'a', url: DATAVIEW_URL })).toEqual({ kind: 'plugin', pluginId: 'dataview' });
    expect(classifyCallFrame({ functionName: 'a', url: 'app://obsidian.md/_plugin/x/y?id=my%20plugin' })).toEqual({ kind: 'plugin', pluginId: 'my plugin' });
    expect(classifyCallFrame({ functionName: 'a', url: 'plugin:%E0%A4%A' })).toEqual({ kind: 'plugin', pluginId: '%E0%A4%A' });
  });

  it('should name Obsidian, the special nodes, built-ins and other scripts', () => {
    expect(classifyCallFrame({ functionName: 'x', url: APP_URL })).toEqual({ kind: 'obsidian' });
    expect(classifyCallFrame({ functionName: '(idle)', url: '' })).toEqual({ kind: 'idle' });
    expect(classifyCallFrame({ functionName: '(program)', url: '' })).toEqual({ kind: 'program' });
    expect(classifyCallFrame({ functionName: '(garbage collector)', url: '' })).toEqual({ kind: 'garbageCollector' });
    expect(classifyCallFrame({ functionName: '(root)', url: '' })).toEqual({ kind: 'root' });
    expect(classifyCallFrame({ functionName: 'now', url: '' })).toEqual({ kind: 'builtIn' });
    expect(classifyCallFrame({ functionName: 'x', url: 'https://example.com/a.js' })).toEqual({ kind: 'other' });
  });
});

describe('getSampleDurations', () => {
  it('should measure each sample to the next one and the last to the end', () => {
    expect(getSampleDurations({ endTime: 100, nodes: [], samples: [1, 1, 1], startTime: 0, timeDeltas: [10, 20, 30] })).toEqual([20, 30, 40]);
  });

  it('should read a missing time delta as no time since the previous sample', () => {
    expect(getSampleDurations({ endTime: 100, nodes: [], samples: [1, 1], startTime: 0, timeDeltas: [10] })).toEqual([0, 90]);
  });

  it('should read a profile with no samples as empty', () => {
    expect(getSampleDurations({ endTime: 100, nodes: [], startTime: 0 })).toEqual([]);
  });
});

describe('getCpuProfileFileName', () => {
  it('should leave no colon in the name', () => {
    expect(getCpuProfileFileName(Date.UTC(2026, 11, 8, 21, 30))).toBe('cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile');
  });
});

describe('getStartupCpuProfileFileName', () => {
  it('should set a startup profile apart from one recorded by hand', () => {
    expect(getStartupCpuProfileFileName(Date.UTC(2026, 11, 8, 21, 30))).toBe('startup-cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile');
  });
});

describe('summarizeCpuProfile', () => {
  // (root) -> app.js loadPlugin -> linter onload -> now (built-in) ; linter onload -> app.js read ; (idle) ; (garbage collector) ; (program)
  // (root) -> dataview a ; (root) -> other script ; (root) -> orphan built-in
  const profile: CpuProfile = {
    endTime: 10_000,
    nodes: [
      node(1, '(root)', '', [2, 6, 7, 8, 9, 10, 11]),
      node(2, 'loadPlugin', APP_URL, [3]),
      node(3, 'onload', LINTER_URL, [4, 5]),
      node(4, 'now', ''),
      node(5, 'read', APP_URL),
      node(6, '(idle)', ''),
      node(7, '(garbage collector)', ''),
      node(8, '(program)', ''),
      node(9, 'a', DATAVIEW_URL),
      node(10, 'x', 'https://example.com/a.js'),
      node(11, 'queueMicrotask', '')
    ],
    // Each sample lasts 1000 us = 1 ms.
    samples: [4, 4, 3, 5, 6, 6, 7, 8, 9, 10, 11].slice(0, 10),
    startTime: 0,
    timeDeltas: [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]
  };

  it('should charge built-ins to their caller, keep idle apart and sum a plugin\'s total over its stack', () => {
    const summary = summarizeCpuProfile(profile);

    expect(summary.durationInMilliseconds).toBe(10);
    expect(summary.idleTimeInMilliseconds).toBe(2);
    expect(summary.busyTimeInMilliseconds).toBe(8);
    expect(summary.rows).toEqual([
      { kind: 'plugin', pluginId: 'obsidian-linter', selfTimeInMilliseconds: 3, totalTimeInMilliseconds: 4 },
      { kind: 'plugin', pluginId: 'dataview', selfTimeInMilliseconds: 1, totalTimeInMilliseconds: 1 },
      { kind: 'obsidian', pluginId: null, selfTimeInMilliseconds: 1, totalTimeInMilliseconds: null },
      { kind: 'garbageCollector', pluginId: null, selfTimeInMilliseconds: 1, totalTimeInMilliseconds: null },
      { kind: 'program', pluginId: null, selfTimeInMilliseconds: 1, totalTimeInMilliseconds: null },
      { kind: 'other', pluginId: null, selfTimeInMilliseconds: 1, totalTimeInMilliseconds: null }
    ]);
  });

  it('should charge a built-in with no scripted caller, and an unknown node, to other', () => {
    const summary = summarizeCpuProfile({
      endTime: 3000,
      nodes: [node(1, '(root)', '', [2]), node(2, 'queueMicrotask', '')],
      samples: [2, 99, 1],
      startTime: 0,
      timeDeltas: [0, 1000, 1000]
    });

    expect(summary.rows).toEqual([{ kind: 'other', pluginId: null, selfTimeInMilliseconds: 3, totalTimeInMilliseconds: null }]);
  });

  it('should charge a built-in at the top of the tree to other', () => {
    const summary = summarizeCpuProfile({
      endTime: 1000,
      nodes: [node(1, 'now', '')],
      samples: [1],
      startTime: 0,
      timeDeltas: [0]
    });

    expect(summary.rows).toEqual([{ kind: 'other', pluginId: null, selfTimeInMilliseconds: 1, totalTimeInMilliseconds: null }]);
  });

  it('should give a row to a plugin that only called other code', () => {
    const summary = summarizeCpuProfile({
      endTime: 1000,
      nodes: [node(1, '(root)', '', [2]), node(2, 'wrapper', DATAVIEW_URL, [3]), node(3, 'read', APP_URL)],
      samples: [3],
      startTime: 0,
      timeDeltas: [0]
    });

    expect(summary.rows).toEqual([
      { kind: 'obsidian', pluginId: null, selfTimeInMilliseconds: 1, totalTimeInMilliseconds: null },
      { kind: 'plugin', pluginId: 'dataview', selfTimeInMilliseconds: 0, totalTimeInMilliseconds: 1 }
    ]);
  });
});
