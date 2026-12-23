import {
  describe,
  expect,
  it
} from 'vitest';

import type { SamplingHeapProfileNode } from './allocation-profile.ts';

import {
  appendAllocationCulpritNoticeText,
  appendAllocationSummary,
  formatAllocationSummary,
  getAllocationCulprit,
  getPluginIdFromScriptUrl,
  summarizeAllocationsBySource
} from './allocation-profile.ts';

function formatBytes(bytes: number): string {
  return `${String(bytes)} B`;
}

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
  it('should name the top sources with their share', () => {
    const totals = [{ bytes: 60, source: 'plugin:a' }, { bytes: 30, source: 'Obsidian' }, { bytes: 10, source: 'plugin:b' }];

    expect(formatAllocationSummary(totals, formatBytes, 2)).toBe('plugin:a 60 B (60%), Obsidian 30 B (30%)');
  });

  it('should say when nothing was sampled', () => {
    expect(formatAllocationSummary([], formatBytes, 2)).toBe('nothing sampled');
  });
});

describe('appendAllocationSummary', () => {
  it('should name a plugin as code, by its id only when it has no name', () => {
    const totals = [{ bytes: 60, source: 'plugin:a' }, { bytes: 30, source: 'Obsidian' }, { bytes: 10, source: 'plugin:b' }];
    const element = createDiv();
    appendAllocationSummary(element, { formatBytes, getPluginName: (pluginId) => pluginId === 'a' ? 'Plugin A' : null, limit: 3, totals });

    expect(element.textContent).toBe('Plugin A 60 B (60%), Obsidian 30 B (30%), b 10 B (10%)');
    expect([...element.querySelectorAll('code')].map((codeEl) => codeEl.textContent)).toEqual(['Plugin A', 'b']);
  });

  it('should say when nothing was sampled', () => {
    const element = createDiv();
    appendAllocationSummary(element, { formatBytes, getPluginName: () => null, limit: 3, totals: [] });

    expect(element.textContent).toBe('nothing sampled');
  });
});

describe('getAllocationCulprit', () => {
  it('should name another plugin that holds at least half of the sampled bytes', () => {
    expect(getAllocationCulprit([{ bytes: 50, source: 'plugin:busy' }, { bytes: 50, source: 'Obsidian' }], 'own')).toEqual({ bytes: 50, pluginId: 'busy', share: 0.5 });
  });

  it('should name nobody below half, for a source that is not a plugin, for this plugin, or when nothing was sampled', () => {
    expect(getAllocationCulprit([{ bytes: 51, source: 'Obsidian' }, { bytes: 49, source: 'plugin:busy' }], 'own')).toBeNull();
    expect(getAllocationCulprit([{ bytes: 49, source: 'plugin:busy' }, { bytes: 30, source: 'Obsidian' }, { bytes: 21, source: 'x' }], 'own')).toBeNull();
    expect(getAllocationCulprit([{ bytes: 90, source: 'Obsidian' }], 'own')).toBeNull();
    expect(getAllocationCulprit([{ bytes: 90, source: 'plugin:own' }], 'own')).toBeNull();
    expect(getAllocationCulprit([], 'own')).toBeNull();
    expect(getAllocationCulprit([{ bytes: 0, source: 'plugin:busy' }], 'own')).toBeNull();
  });
});

describe('appendAllocationCulpritNoticeText', () => {
  const culprit = { bytes: 2048, pluginId: 'busy', share: 0.625 };

  it('should name the plugin, its share, its bytes and the window', () => {
    const element = createDiv();
    appendAllocationCulpritNoticeText(element, { culprit, formatBytes, getPluginName: () => 'Busy', windowInMilliseconds: 14 * 60_000 });
    expect(element.querySelector('code')?.textContent).toBe('Busy');
    expect(element.textContent).toBe('Busy allocated 63% (2048 B) of the memory sampled over the last 14 min.');
  });

  it('should fall back to the plugin id, and never say less than 1 min', () => {
    const element = createDiv();
    appendAllocationCulpritNoticeText(element, { culprit, formatBytes, getPluginName: () => null, windowInMilliseconds: 0 });
    expect(element.textContent).toBe('busy allocated 63% (2048 B) of the memory sampled over the last 1 min.');
  });
});
