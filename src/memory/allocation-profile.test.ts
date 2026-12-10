import {
  describe,
  expect,
  it
} from 'vitest';

import type { SamplingHeapProfileNode } from './allocation-profile.ts';

import {
  formatAllocationSummary,
  getPluginIdFromScriptUrl,
  summarizeAllocationsBySource
} from './allocation-profile.ts';

function node(url: string, selfSize: number, children: SamplingHeapProfileNode[] = []): SamplingHeapProfileNode {
  return { callFrame: { functionName: 'f', url }, children, selfSize };
}

describe('getPluginIdFromScriptUrl', () => {
  it('should read the plugin id of a plugin script', () => {
    expect(getPluginIdFromScriptUrl('plugin:vault-caretaker')).toBe('vault-caretaker');
    expect(getPluginIdFromScriptUrl('plugin:my%20plugin')).toBe('my plugin');
  });

  it('should read the plugin id of a script served by the plugin script loader', () => {
    // Cspell:disable-next-line -- A real URL, whose encoded slashes glue an F onto the folder names.
    expect(getPluginIdFromScriptUrl('app://obsidian.md/_plugin/3544d75243719893/.obsidian%2Fplugins%2Fdataview?id=dataview')).toBe('dataview');
    expect(getPluginIdFromScriptUrl('app://obsidian.md/_plugin/abc/x?v=1&id=my%20plugin#frag')).toBe('my plugin');
  });

  it('should keep an id that is not valid URL encoding', () => {
    expect(getPluginIdFromScriptUrl('plugin:bad%E0')).toBe('bad%E0');
  });

  it('should return null for other scripts', () => {
    expect(getPluginIdFromScriptUrl('app://obsidian.md/app.js')).toBeNull();
    expect(getPluginIdFromScriptUrl('')).toBeNull();
  });
});

describe('summarizeAllocationsBySource', () => {
  it('should charge an allocation to the innermost plugin frame on its stack', () => {
    const innerPlugin = node('plugin:inner', 0, [node('app://obsidian.md/app.js', 100, [node('', 1000)])]);
    const profile = {
      head: node('', 0, [node('plugin:outer', 1, [node('app://obsidian.md/app.js', 10, [innerPlugin])])])
    };

    expect(summarizeAllocationsBySource(profile)).toEqual([
      { bytes: 1100, source: 'plugin:inner' },
      { bytes: 11, source: 'plugin:outer' }
    ]);
  });

  it('should charge an allocation with no plugin frame to the innermost script with a URL, and a plugin script to its plugin', () => {
    const profile = {
      head: node('', 5, [
        node('app://obsidian.md/app.js', 20, [node('', 30)]),
        node('app://obsidian.md/_plugin/abc/x?id=probe', 7),
        node('https://example.com/x.js', 40)
      ])
    };

    expect(summarizeAllocationsBySource(profile)).toEqual([
      { bytes: 50, source: 'Obsidian' },
      { bytes: 40, source: 'https://example.com/x.js' },
      { bytes: 7, source: 'plugin:probe' },
      { bytes: 5, source: '(no script)' }
    ]);
  });

  it('should order equal totals by source', () => {
    const profile = { head: node('', 0, [node('plugin:b', 1), node('plugin:a', 1)]) };

    expect(summarizeAllocationsBySource(profile).map((total) => total.source)).toEqual(['plugin:a', 'plugin:b']);
  });
});

describe('formatAllocationSummary', () => {
  function formatBytes(bytes: number): string {
    return `${String(bytes)} B`;
  }

  it('should name the top sources with their share', () => {
    const totals = [{ bytes: 60, source: 'plugin:a' }, { bytes: 30, source: 'Obsidian' }, { bytes: 10, source: 'plugin:b' }];

    expect(formatAllocationSummary(totals, formatBytes, 2)).toBe('plugin:a 60 B (60%), Obsidian 30 B (30%)');
  });

  it('should say when nothing was sampled', () => {
    expect(formatAllocationSummary([], formatBytes, 2)).toBe('nothing sampled');
  });
});
