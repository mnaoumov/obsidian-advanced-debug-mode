// Pure helpers that read a sampling heap profile (Chromium's `HeapProfiler.SamplingHeapProfile`) and say which source
// allocated how much. Nothing here touches Node.js, Electron or the DOM.

/**
 * The bytes a source allocated while the sampler ran.
 */
export interface AllocationSourceTotal {
  readonly bytes: number;
  readonly source: string;
}

/**
 * The part of `HeapProfiler.SamplingHeapProfile` the summary reads.
 */
export interface SamplingHeapProfile {
  readonly head: SamplingHeapProfileNode;
}

/**
 * The part of `Runtime.CallFrame` the summary reads.
 */
export interface SamplingHeapProfileCallFrame {
  readonly functionName: string;
  readonly url: string;
}

/**
 * The part of `HeapProfiler.SamplingHeapProfileNode` the summary reads.
 */
export interface SamplingHeapProfileNode {
  readonly callFrame: SamplingHeapProfileCallFrame;
  readonly children: readonly SamplingHeapProfileNode[];
  readonly selfSize: number;
}

interface PendingNode {
  readonly fallbackSource: null | string;
  readonly node: SamplingHeapProfileNode;
  readonly pluginSource: null | string;
}

// The two names a plugin's script has in Obsidian 1.15. The `plugin-script-root` loader serves it as
// `app://obsidian.md/_plugin/<hash>/<url-encoded folder>?id=<id>`, which is the URL a sampling profile names (checked in the
// desktop integration test). The `eval` fallback names it `plugin:<url-encoded id>` through its `//# sourceURL`.
const PLUGIN_URL_REGEXP = /^plugin:(?<EncodedPluginId>[^:]+)/;
const PLUGIN_SCRIPT_ROOT_URL_REGEXP = /^app:\/\/obsidian\.md\/_plugin\/[^?]*\?(?:[^#]*&)?id=(?<EncodedPluginId>[^&#]+)/;
const OBSIDIAN_URL_PREFIX = 'app://';
const NO_SCRIPT_SOURCE = '(no script)';
const OBSIDIAN_SOURCE = 'Obsidian';

/**
 * One line for the trail: the top sources and their share, largest first.
 */
export function formatAllocationSummary(totals: readonly AllocationSourceTotal[], formatBytes: (bytes: number) => string, limit: number): string {
  const PERCENT = 100;
  const all = totals.reduce((sum, total) => sum + total.bytes, 0);
  return all === 0 ? 'nothing sampled' : totals
    .slice(0, limit)
    .map((total) => `${total.source} ${formatBytes(total.bytes)} (${(total.bytes / all * PERCENT).toFixed(0)}%)`)
    .join(', ');
}

/**
 * The plugin id a script URL names, or `null` when the script is not a plugin's.
 */
export function getPluginIdFromScriptUrl(url: string): null | string {
  const encodedPluginId = (PLUGIN_SCRIPT_ROOT_URL_REGEXP.exec(url) ?? PLUGIN_URL_REGEXP.exec(url))?.groups?.['EncodedPluginId'];
  if (encodedPluginId === undefined) {
    return null;
  }

  try {
    return decodeURIComponent(encodedPluginId);
  } catch {
    return encodedPluginId;
  }
}

/**
 * Sums the sampled bytes per source, largest first.
 *
 * An allocation belongs to the innermost plugin frame on its stack, so a plugin that allocates through Obsidian's API is
 * charged for it. With no plugin frame on the stack it belongs to the innermost script that has a URL: `Obsidian` for
 * Obsidian's own scripts, the URL otherwise, and `(no script)` when no frame has one.
 */
export function summarizeAllocationsBySource(profile: SamplingHeapProfile): AllocationSourceTotal[] {
  const bytesBySource = new Map<string, number>();
  // An explicit stack: a profile tree is as deep as the deepest sampled stack, which can exceed the call stack of a recursive walk.
  const pending: PendingNode[] = [{ fallbackSource: null, node: profile.head, pluginSource: null }];

  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { node } = item;
    const url = node.callFrame.url;
    const pluginId = getPluginIdFromScriptUrl(url);
    const pluginSource = pluginId === null ? item.pluginSource : `plugin:${pluginId}`;
    const fallbackSource = url ? getNonPluginSource(url) : item.fallbackSource;

    if (node.selfSize > 0) {
      const source = pluginSource ?? fallbackSource ?? NO_SCRIPT_SOURCE;
      bytesBySource.set(source, (bytesBySource.get(source) ?? 0) + node.selfSize);
    }

    for (const child of node.children) {
      pending.push({ fallbackSource, node: child, pluginSource });
    }
  }

  return [...bytesBySource]
    .map(([source, bytes]) => ({ bytes, source }))
    .sort((a, b) => b.bytes - a.bytes || a.source.localeCompare(b.source));
}

function getNonPluginSource(url: string): string {
  return url.startsWith(OBSIDIAN_URL_PREFIX) ? OBSIDIAN_SOURCE : url;
}
