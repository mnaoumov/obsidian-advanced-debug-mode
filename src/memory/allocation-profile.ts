// Pure helpers that read a sampling heap profile (Chromium's `HeapProfiler.SamplingHeapProfile`) and say which source
// allocated how much. Nothing here touches Node.js or Electron; the `append...` ones build what a notice shows.

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';

/**
 * The plugin that allocated most of what a profile sampled.
 */
export interface AllocationCulprit {
  readonly bytes: number;
  readonly pluginId: string;
  readonly share: number;
}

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

interface AppendAllocationCulpritNoticeTextOptions {
  readonly culprit: AllocationCulprit;
  readonly formatBytes: (bytes: number) => string;
  readonly getPluginName: (pluginId: string) => null | string;
  readonly windowInMilliseconds: number;
}

interface AppendAllocationSummaryOptions {
  readonly formatBytes: (bytes: number) => string;
  readonly getPluginName: (pluginId: string) => null | string;
  readonly limit: number;
  readonly totals: readonly AllocationSourceTotal[];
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
const NOTHING_SAMPLED = 'nothing sampled';
const OBSIDIAN_SOURCE = 'Obsidian';
const PLUGIN_SOURCE_PREFIX = 'plugin:';
// Below a majority the evidence is too weak to put a Disable button in front of the user.
const CULPRIT_MIN_SHARE = 0.5;
const PERCENT = 100;
const MILLISECONDS_IN_MINUTE = 60_000;

/**
 * The notice text naming the plugin behind the allocations.
 */
export function appendAllocationCulpritNoticeText(element: DocumentFragment | HTMLElement, options: AppendAllocationCulpritNoticeTextOptions): void {
  const { culprit } = options;
  const name = options.getPluginName(culprit.pluginId) ?? culprit.pluginId;
  const minutes = Math.max(1, Math.round(options.windowInMilliseconds / MILLISECONDS_IN_MINUTE));
  appendCodeBlock(element, name);
  element.appendText(` allocated ${(culprit.share * PERCENT).toFixed(0)}% (${options.formatBytes(culprit.bytes)}) of the memory sampled over the last ${String(minutes)} min.`);
}

/**
 * The summary {@link formatAllocationSummary} gives, for a notice: a plugin by its name as code instead of `plugin:<id>`.
 */
export function appendAllocationSummary(element: DocumentFragment | HTMLElement, options: AppendAllocationSummaryOptions): void {
  const { formatBytes, getPluginName, limit, totals } = options;
  const all = getTotalBytes(totals);
  if (all === 0) {
    element.appendText(NOTHING_SAMPLED);
    return;
  }

  for (const [index, total] of totals.slice(0, limit).entries()) {
    if (index > 0) {
      element.appendText(', ');
    }
    if (total.source.startsWith(PLUGIN_SOURCE_PREFIX)) {
      const pluginId = total.source.slice(PLUGIN_SOURCE_PREFIX.length);
      appendCodeBlock(element, getPluginName(pluginId) ?? pluginId);
    } else {
      element.appendText(total.source);
    }
    element.appendText(` ${formatAllocationShare(total, all, formatBytes)}`);
  }
}

/**
 * One line for the trail: the top sources and their share, largest first.
 */
export function formatAllocationSummary(totals: readonly AllocationSourceTotal[], formatBytes: (bytes: number) => string, limit: number): string {
  const all = getTotalBytes(totals);
  return all === 0 ? NOTHING_SAMPLED : totals
    .slice(0, limit)
    .map((total) => `${total.source} ${formatAllocationShare(total, all, formatBytes)}`)
    .join(', ');
}

/**
 * The plugin to name: the top source, when it is another plugin's and holds at least half of the sampled bytes.
 *
 * @param totals - The totals, largest first, as `summarizeAllocationsBySource` returns them.
 * @param ownPluginId - This plugin's id: its own allocations are never offered for disabling.
 * @returns The culprit, or `null`.
 */
export function getAllocationCulprit(totals: readonly AllocationSourceTotal[], ownPluginId: string): AllocationCulprit | null {
  const all = getTotalBytes(totals);
  const top = totals[0];
  if (all === 0 || !top?.source.startsWith(PLUGIN_SOURCE_PREFIX)) {
    return null;
  }

  const pluginId = top.source.slice(PLUGIN_SOURCE_PREFIX.length);
  const share = top.bytes / all;
  return pluginId === ownPluginId || share < CULPRIT_MIN_SHARE ? null : { bytes: top.bytes, pluginId, share };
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
    const pluginSource = pluginId === null ? item.pluginSource : `${PLUGIN_SOURCE_PREFIX}${pluginId}`;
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

function formatAllocationShare(total: AllocationSourceTotal, all: number, formatBytes: (bytes: number) => string): string {
  return `${formatBytes(total.bytes)} (${(total.bytes / all * PERCENT).toFixed(0)}%)`;
}

function getNonPluginSource(url: string): string {
  return url.startsWith(OBSIDIAN_URL_PREFIX) ? OBSIDIAN_SOURCE : url;
}

function getTotalBytes(totals: readonly AllocationSourceTotal[]): number {
  return totals.reduce((sum, total) => sum + total.bytes, 0);
}
