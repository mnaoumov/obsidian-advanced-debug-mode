/**
 * A CPU profile, as `Profiler.stop` returns it and as DevTools reads a `.cpuprofile` file. Times are in microseconds.
 */
export interface CpuProfile {
  readonly endTime: number;
  readonly nodes: readonly CpuProfileNode[];
  readonly samples?: readonly number[];
  readonly startTime: number;
  readonly timeDeltas?: readonly number[];
}

/**
 * One function in a CPU profile, as the `Profiler` domain of the Chrome DevTools Protocol returns it.
 */
export interface CpuProfileCallFrame {
  readonly functionName: string;
  // Zero-based, as the protocol reports it.
  readonly lineNumber?: number;
  readonly url: string;
}

/**
 * One node of the call tree of a CPU profile.
 */
export interface CpuProfileNode {
  readonly callFrame: CpuProfileCallFrame;
  readonly children?: readonly number[];
  readonly id: number;
}

/**
 * One row of the summary: a plugin, Obsidian's own code, the garbage collector, V8 and the browser, or anything else.
 */
export type CpuProfileRow = NonPluginCpuProfileRow | PluginCpuProfileRow;

/**
 * What the time of one row of the summary was spent in.
 */
export type CpuProfileRowKind = CpuProfileRow['kind'];

/**
 * The CPU time of a profile, summed per plugin.
 */
export interface CpuProfileSummary {
  readonly busyTimeInMilliseconds: number;
  readonly durationInMilliseconds: number;
  readonly idleTimeInMilliseconds: number;
  // Busy rows only, highest self time first.
  readonly rows: readonly CpuProfileRow[];
}

/**
 * What one frame of a profile belongs to.
 */
export type FrameCategory = NonPluginFrameCategory | PluginFrameCategory;

/**
 * A row of the summary that is not a plugin.
 */
export interface NonPluginCpuProfileRow {
  readonly kind: 'garbageCollector' | 'obsidian' | 'other' | 'program';
  readonly pluginId: null;
  // The time spent in this row's own code.
  readonly selfTimeInMilliseconds: number;
  readonly totalTimeInMilliseconds: null;
}

/**
 * A frame that belongs to no plugin.
 */
export interface NonPluginFrameCategory {
  readonly kind: 'builtIn' | 'garbageCollector' | 'idle' | 'obsidian' | 'other' | 'program' | 'root';
}

/**
 * A plugin's row of the summary.
 */
export interface PluginCpuProfileRow {
  readonly kind: 'plugin';
  readonly pluginId: string;
  // The time spent in the plugin's own code.
  readonly selfTimeInMilliseconds: number;
  // The time with any of the plugin's functions on the stack, so it includes what the plugin called.
  readonly totalTimeInMilliseconds: number;
}

/**
 * A frame of a plugin's script.
 */
export interface PluginFrameCategory {
  readonly kind: 'plugin';
  readonly pluginId: string;
}

interface RowKey {
  readonly key: string;
  readonly kind: CpuProfileRowKind;
  readonly pluginId: null | string;
}

interface SelfTimeEntry {
  readonly kind: CpuProfileRowKind;
  readonly pluginId: null | string;
  readonly time: number;
}

interface TimedSample {
  // In microseconds.
  readonly duration: number;
  readonly nodeId: number;
}

interface TimestampedSample {
  readonly nodeId: number;
  // In microseconds.
  readonly timestamp: number;
}

const MICROSECONDS_PER_MILLISECOND = 1000;

// Obsidian's protocol loader serves a plugin's `main.js` from `app://obsidian.md/_plugin/<hash>/<encoded folder>?id=<plugin id>`.
const PROTOCOL_PLUGIN_URL_REGEXP = /^app:\/\/obsidian\.md\/_plugin\/[^?]*\?(?:.*&)?id=(?<EncodedPluginId>[^&#]+)/;
// Its `eval` fallback names the script `plugin:<encoded plugin id>` through `//# sourceURL`.
const EVAL_PLUGIN_URL_REGEXP = /^plugin:(?<EncodedPluginId>[^:\s]+)/;
// Obsidian's own scripts on the desktop app.
const OBSIDIAN_URL_PREFIX = 'app://obsidian.md/';

/**
 * Names what a frame of a CPU profile belongs to, from its URL and function name.
 *
 * @param callFrame - The frame.
 * @returns The frame's category. A built-in function, which has no URL, is `builtIn`: its time belongs to whatever
 * called it.
 */
export function classifyCallFrame(callFrame: CpuProfileCallFrame): FrameCategory {
  if (!callFrame.url) {
    switch (callFrame.functionName) {
      case '(garbage collector)': {
        return { kind: 'garbageCollector' };
      }
      case '(idle)': {
        return { kind: 'idle' };
      }
      case '(program)': {
        return { kind: 'program' };
      }
      case '(root)': {
        return { kind: 'root' };
      }
      default: {
        return { kind: 'builtIn' };
      }
    }
  }

  const encodedPluginId = PROTOCOL_PLUGIN_URL_REGEXP.exec(callFrame.url)?.groups?.['EncodedPluginId']
    ?? EVAL_PLUGIN_URL_REGEXP.exec(callFrame.url)?.groups?.['EncodedPluginId'];
  if (encodedPluginId !== undefined) {
    return { kind: 'plugin', pluginId: decodePluginId(encodedPluginId) };
  }

  if (callFrame.url.startsWith(OBSIDIAN_URL_PREFIX)) {
    return { kind: 'obsidian' };
  }

  return { kind: 'other' };
}

/**
 * The file name a profile recorded at a time is saved under, safe on every file system.
 *
 * @param timestamp - The time the recording started, in milliseconds since the epoch.
 * @returns A name such as `cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile`.
 */
export function getCpuProfileFileName(timestamp: number): string {
  return `cpu-profile-${new Date(timestamp).toISOString().replaceAll(':', '-')}.cpuprofile`;
}

/**
 * The duration of each sample, in microseconds, the way DevTools reads them: from one sample's timestamp to the next,
 * and the last one to the end of the profile.
 *
 * @param profile - The profile.
 * @returns One duration per sample.
 */
export function getSampleDurations(profile: CpuProfile): number[] {
  return getTimedSamples(profile).map((sample) => sample.duration);
}

/**
 * The file name a startup profile is saved under, apart from the profiles recorded by hand.
 *
 * @param timestamp - The time the recording started, in milliseconds since the epoch.
 * @returns A name such as `startup-cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile`.
 */
export function getStartupCpuProfileFileName(timestamp: number): string {
  return `startup-${getCpuProfileFileName(timestamp)}`;
}

/**
 * Sums the CPU time of a profile per plugin.
 *
 * Self time goes to the row of the function a sample landed in. A built-in function, such as `performance.now` or a
 * file-system call, has no script of its own, so its time goes to the nearest caller that has one: a plugin that spins
 * on `performance.now()` is charged for it. Total time counts a sample once for every plugin with a function anywhere
 * on its stack.
 *
 * @param profile - The profile.
 * @returns The summary.
 */
export function summarizeCpuProfile(profile: CpuProfile): CpuProfileSummary {
  const nodesById = new Map<number, CpuProfileNode>();
  const parentIds = new Map<number, number>();
  for (const node of profile.nodes) {
    nodesById.set(node.id, node);
    for (const childId of node.children ?? []) {
      parentIds.set(childId, node.id);
    }
  }

  const selfCategories = new Map<number, FrameCategory>();
  const stackPluginIds = new Map<number, ReadonlySet<string>>();

  function getSelfCategory(nodeId: number): FrameCategory {
    const cached = selfCategories.get(nodeId);
    if (cached) {
      return cached;
    }
    const node = nodesById.get(nodeId);
    let category: FrameCategory = node ? classifyCallFrame(node.callFrame) : { kind: 'other' };
    if (category.kind === 'builtIn') {
      const parentId = parentIds.get(nodeId);
      category = parentId === undefined ? { kind: 'other' } : getSelfCategory(parentId);
      if (category.kind === 'root') {
        category = { kind: 'other' };
      }
    }
    selfCategories.set(nodeId, category);
    return category;
  }

  function getStackPluginIds(nodeId: number): ReadonlySet<string> {
    const cached = stackPluginIds.get(nodeId);
    if (cached) {
      return cached;
    }
    const parentId = parentIds.get(nodeId);
    const pluginIds = new Set(parentId === undefined ? [] : getStackPluginIds(parentId));
    const node = nodesById.get(nodeId);
    const category = node ? classifyCallFrame(node.callFrame) : null;
    if (category?.kind === 'plugin') {
      pluginIds.add(category.pluginId);
    }
    stackPluginIds.set(nodeId, pluginIds);
    return pluginIds;
  }

  const selfTimes = new Map<string, SelfTimeEntry>();
  const totalTimes = new Map<string, number>();
  let idleTime = 0;
  for (const { duration, nodeId } of getTimedSamples(profile)) {
    const category = getSelfCategory(nodeId);
    if (category.kind === 'idle') {
      idleTime += duration;
      continue;
    }

    const row = toRowKey(category);
    const entry = selfTimes.get(row.key);
    selfTimes.set(row.key, { kind: row.kind, pluginId: row.pluginId, time: (entry?.time ?? 0) + duration });

    for (const pluginId of getStackPluginIds(nodeId)) {
      totalTimes.set(pluginId, (totalTimes.get(pluginId) ?? 0) + duration);
    }
  }

  const rows: CpuProfileRow[] = [];
  for (const entry of selfTimes.values()) {
    if (entry.kind !== 'plugin') {
      rows.push({ kind: entry.kind, pluginId: null, selfTimeInMilliseconds: entry.time / MICROSECONDS_PER_MILLISECOND, totalTimeInMilliseconds: null });
    }
  }

  // A plugin's self time is on its own stack, so every plugin with self time has a total. A plugin that only called
  // others, and never ran its own code when a sample was taken, still gets a row.
  for (const [pluginId, totalTime] of totalTimes) {
    rows.push({
      kind: 'plugin',
      pluginId,
      selfTimeInMilliseconds: (selfTimes.get(`plugin:${pluginId}`)?.time ?? 0) / MICROSECONDS_PER_MILLISECOND,
      totalTimeInMilliseconds: totalTime / MICROSECONDS_PER_MILLISECOND
    });
  }

  rows.sort((a, b) => b.selfTimeInMilliseconds - a.selfTimeInMilliseconds || (b.totalTimeInMilliseconds ?? 0) - (a.totalTimeInMilliseconds ?? 0));

  const busyTime = [...selfTimes.values()].reduce((sum, entry) => sum + entry.time, 0);
  return {
    busyTimeInMilliseconds: busyTime / MICROSECONDS_PER_MILLISECOND,
    durationInMilliseconds: Math.max(0, profile.endTime - profile.startTime) / MICROSECONDS_PER_MILLISECOND,
    idleTimeInMilliseconds: idleTime / MICROSECONDS_PER_MILLISECOND,
    rows
  };
}

function decodePluginId(encodedPluginId: string): string {
  try {
    return decodeURIComponent(encodedPluginId);
  } catch {
    return encodedPluginId;
  }
}

function getTimedSamples(profile: CpuProfile): TimedSample[] {
  const timeDeltas = profile.timeDeltas ?? [];
  const timestampedSamples: TimestampedSample[] = [];
  let timestamp = profile.startTime;
  for (const [index, nodeId] of (profile.samples ?? []).entries()) {
    timestamp += timeDeltas[index] ?? 0;
    timestampedSamples.push({ nodeId, timestamp });
  }

  return timestampedSamples.map((sample, index) => {
    const nextTimestamp = timestampedSamples[index + 1]?.timestamp ?? profile.endTime;
    return { duration: Math.max(0, nextTimestamp - sample.timestamp), nodeId: sample.nodeId };
  });
}

function toRowKey(category: FrameCategory): RowKey {
  switch (category.kind) {
    case 'garbageCollector':
    case 'obsidian':
    case 'program': {
      return { key: category.kind, kind: category.kind, pluginId: null };
    }
    case 'plugin': {
      return { key: `plugin:${category.pluginId}`, kind: 'plugin', pluginId: category.pluginId };
    }
    default: {
      return { key: 'other', kind: 'other', pluginId: null };
    }
  }
}
