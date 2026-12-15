// Pure helpers of the freeze profiler: they read one segment of the rolling CPU profile and say which code kept the
// window busy. Nothing here touches the debugger, Node.js or the DOM.

import type {
  CpuProfile,
  CpuProfileCallFrame,
  CpuProfileNode,
  FrameCategory
} from '../cpu-profile/cpu-profile.ts';

import { classifyCallFrame } from '../cpu-profile/cpu-profile.ts';

/**
 * The code a blocked sample is charged to.
 */
export type FreezeCulprit = GarbageCollectorFreezeCulprit | NonPluginFreezeCulprit | PluginFreezeCulprit;

/**
 * One culprit's part of the blocked time of a segment.
 */
export interface FreezeCulpritShare {
  readonly culprit: FreezeCulprit;
  // The garbage collection inside the freezes this culprit led, which the profiler cannot put on any stack.
  readonly garbageCollectionInMilliseconds: number;
  // The stack it spent the most blocked time in, innermost frame first.
  readonly heaviestStack: readonly string[];
  // The blocked time of the samples charged to it.
  readonly ownTimeInMilliseconds: number;
}

/**
 * One run of blocking samples of at least the threshold.
 */
export interface FreezeRun {
  readonly credits: readonly FreezeRunCredit[];
  readonly durationInMilliseconds: number;
  // From the start of the profile.
  readonly startOffsetInMilliseconds: number;
}

/**
 * What one culprit is charged with in one run: its own time, plus the run's garbage collection when it led the run.
 */
export interface FreezeRunCredit {
  readonly culprit: FreezeCulprit;
  readonly timeInMilliseconds: number;
}

/**
 * What one segment of the rolling profile says about freezes.
 */
export interface FreezeSegmentAnalysis {
  // The sum of the freezes.
  readonly blockedTimeInMilliseconds: number;
  readonly durationInMilliseconds: number;
  readonly freezes: readonly FreezeRun[];
  // All garbage collection inside the freezes, whoever led them.
  readonly garbageCollectionInMilliseconds: number;
  // Highest credited time first: own time plus the garbage collection of the freezes it led.
  readonly shares: readonly FreezeCulpritShare[];
}

interface AnalyzeFreezeSegmentOptions {
  // The plugin doing the profiling. Its wrappers (long stack traces, the command patch) sit on many stacks, so its
  // frames are skipped when looking for the plugin a sample belongs to, and only its own leaf time is charged to it.
  readonly ownPluginId: string;
  // A run of blocking samples at least this long is a freeze.
  readonly thresholdInMilliseconds: number;
}

interface CulpritTime {
  readonly culprit: FreezeCulprit;
  readonly time: number;
}

interface GarbageCollectorFreezeCulprit {
  readonly kind: 'garbageCollector';
}

interface NonPluginFreezeCulprit {
  readonly kind: 'obsidian' | 'other';
}

interface PluginFreezeCulprit {
  readonly kind: 'plugin';
  readonly pluginId: string;
}

interface SampleCharge {
  readonly culprit: FreezeCulprit;
  readonly duration: number;
  readonly node: CpuProfileNode;
}

const MAX_STACK_FRAMES = 12;
const MICROSECONDS_PER_MILLISECOND = 1000;
const OBSIDIAN_URL_PREFIX = 'app://obsidian.md/';
const PROTOCOL_PLUGIN_URL_REGEXP = /^app:\/\/obsidian\.md\/_plugin\/[^?]*\?(?:.*&)?id=(?<EncodedPluginId>[^&#]+)/;

interface Tree {
  readonly nodesById: ReadonlyMap<number, CpuProfileNode>;
  // The parent of each node, by the node's id.
  readonly parents: ReadonlyMap<number, CpuProfileNode>;
}

// Times in this file's accumulators are in microseconds, as the profile gives them.
class CulpritAccumulator {
  public garbageCollectionTime = 0;
  public ownTime = 0;
  public readonly timeByNode = new Map<CpuProfileNode, number>();

  public constructor(public readonly culprit: FreezeCulprit) {}
}

class RunAccumulator {
  public readonly culpritTimes = new Map<string, CulpritTime>();
  public duration = 0;
  public garbageCollectionTime = 0;
  public readonly samples: SampleCharge[] = [];

  public constructor(public readonly startOffset: number) {}

  public add(sample: SampleCharge): void {
    this.duration += sample.duration;
    this.samples.push(sample);
    if (sample.culprit.kind === 'garbageCollector') {
      this.garbageCollectionTime += sample.duration;
      return;
    }
    const key = getFreezeCulpritKey(sample.culprit);
    const entry = this.culpritTimes.get(key);
    this.culpritTimes.set(key, { culprit: sample.culprit, time: (entry?.time ?? 0) + sample.duration });
  }
}

/**
 * Finds the freezes of one segment of the rolling profile and charges their time.
 *
 * A sample blocks when the renderer runs a script or the garbage collector; `(idle)` and `(program)` (the browser's
 * own work, and the event loop waiting where V8 is not told it is idle) end a run. A run at least the threshold long is
 * a freeze.
 *
 * Each blocked script sample is charged to the innermost plugin frame on its stack, so a plugin that wraps another
 * plugin's function is not charged for that function's time. A sample with no plugin frame goes to the category of
 * its leaf: Obsidian, the profiling plugin's own code, or other scripts. The garbage collector runs off any stack, so
 * its samples are charged to the culprit with the most time in the same freeze, or to garbage collection alone when
 * the freeze has nothing else.
 *
 * @param profile - The segment.
 * @param options - The threshold and the profiling plugin.
 * @returns The analysis.
 */
export function analyzeFreezeSegment(profile: CpuProfile, options: AnalyzeFreezeSegmentOptions): FreezeSegmentAnalysis {
  const tree = buildTree(profile);
  const chargeCache = new Map<number, FreezeCulprit | null>();
  function getCharge(leaf: CpuProfileNode): FreezeCulprit | null {
    if (!chargeCache.has(leaf.id)) {
      chargeCache.set(leaf.id, chargeSample(tree, leaf, options.ownPluginId));
    }
    return chargeCache.get(leaf.id) ?? null;
  }

  const runs: RunAccumulator[] = [];
  let current: null | RunAccumulator = null;
  const thresholdInMicroseconds = options.thresholdInMilliseconds * MICROSECONDS_PER_MILLISECOND;

  function closeRun(run: null | RunAccumulator): null {
    if (run && run.duration >= thresholdInMicroseconds) {
      runs.push(run);
    }
    return null;
  }

  const samples = profile.samples ?? [];
  const timeDeltas = profile.timeDeltas ?? [];
  let sampleTimestamp = profile.startTime;

  for (const [index, nodeId] of samples.entries()) {
    sampleTimestamp += timeDeltas[index] ?? 0;
    // A sample lasts until the next one, and the last one until the end of the profile, as DevTools reads them.
    const nextTimestamp = index + 1 < samples.length ? sampleTimestamp + (timeDeltas[index + 1] ?? 0) : profile.endTime;
    const duration = Math.max(0, nextTimestamp - sampleTimestamp);
    const node = tree.nodesById.get(nodeId);
    const culprit = node ? getCharge(node) : null;
    if (!node || culprit === null) {
      current = closeRun(current);
      continue;
    }

    current ??= new RunAccumulator(sampleTimestamp - profile.startTime);
    current.add({ culprit, duration, node });
  }
  closeRun(current);

  const accumulators = new Map<string, CulpritAccumulator>();
  function getAccumulator(culprit: FreezeCulprit): CulpritAccumulator {
    const key = getFreezeCulpritKey(culprit);
    let accumulator = accumulators.get(key);
    if (!accumulator) {
      accumulator = new CulpritAccumulator(culprit);
      accumulators.set(key, accumulator);
    }
    return accumulator;
  }

  const freezes: FreezeRun[] = [];
  let garbageCollectionTime = 0;
  for (const run of runs) {
    garbageCollectionTime += run.garbageCollectionTime;
    const leader = [...run.culpritTimes.values()].sort((a, b) => b.time - a.time)[0]?.culprit ?? { kind: 'garbageCollector' };
    for (const sample of run.samples) {
      if (sample.culprit.kind === 'garbageCollector') {
        const leaderAccumulator = getAccumulator(leader);
        if (leader.kind === 'garbageCollector') {
          leaderAccumulator.ownTime += sample.duration;
        } else {
          leaderAccumulator.garbageCollectionTime += sample.duration;
        }
        continue;
      }
      const accumulator = getAccumulator(sample.culprit);
      accumulator.ownTime += sample.duration;
      accumulator.timeByNode.set(sample.node, (accumulator.timeByNode.get(sample.node) ?? 0) + sample.duration);
    }

    const credits: FreezeRunCredit[] = [...run.culpritTimes.values()].map(({ culprit, time }) => ({
      culprit,
      timeInMilliseconds: (time + (culprit === leader ? run.garbageCollectionTime : 0)) / MICROSECONDS_PER_MILLISECOND
    }));
    if (leader.kind === 'garbageCollector') {
      credits.push({ culprit: leader, timeInMilliseconds: run.garbageCollectionTime / MICROSECONDS_PER_MILLISECOND });
    }
    credits.sort((a, b) => b.timeInMilliseconds - a.timeInMilliseconds);
    freezes.push({
      credits,
      durationInMilliseconds: run.duration / MICROSECONDS_PER_MILLISECOND,
      startOffsetInMilliseconds: run.startOffset / MICROSECONDS_PER_MILLISECOND
    });
  }

  const shares: FreezeCulpritShare[] = [...accumulators.values()].map((accumulator) => ({
    culprit: accumulator.culprit,
    garbageCollectionInMilliseconds: accumulator.garbageCollectionTime / MICROSECONDS_PER_MILLISECOND,
    heaviestStack: getHeaviestStack(tree, accumulator.timeByNode),
    ownTimeInMilliseconds: accumulator.ownTime / MICROSECONDS_PER_MILLISECOND
  }));
  shares.sort((a, b) => getShareTime(b) - getShareTime(a));

  return {
    blockedTimeInMilliseconds: freezes.reduce((sum, freeze) => sum + freeze.durationInMilliseconds, 0),
    durationInMilliseconds: Math.max(0, profile.endTime - profile.startTime) / MICROSECONDS_PER_MILLISECOND,
    freezes,
    garbageCollectionInMilliseconds: garbageCollectionTime / MICROSECONDS_PER_MILLISECOND,
    shares
  };
}

/**
 * Formats one frame of a stack: `<function> <script>:<line>`, `<function> (native)` for a built-in.
 *
 * @param callFrame - The frame.
 * @returns The text.
 */
export function formatStackFrame(callFrame: CpuProfileCallFrame): string {
  const functionName = callFrame.functionName || '(anonymous)';
  if (!callFrame.url) {
    return `${functionName} (native)`;
  }

  const line = callFrame.lineNumber === undefined ? '' : `:${String(callFrame.lineNumber + 1)}`;
  return `${functionName} ${shortenScriptUrl(callFrame.url)}${line}`;
}

/**
 * A key that tells culprits apart.
 *
 * @param culprit - The culprit.
 * @returns `plugin:<id>`, or the kind.
 */
export function getFreezeCulpritKey(culprit: FreezeCulprit): string {
  return culprit.kind === 'plugin' ? `plugin:${culprit.pluginId}` : culprit.kind;
}

/**
 * The time a share is ranked by: own time and the garbage collection of the freezes it led.
 *
 * @param share - The share.
 * @returns The time, in milliseconds.
 */
export function getShareTime(share: FreezeCulpritShare): number {
  return share.ownTimeInMilliseconds + share.garbageCollectionInMilliseconds;
}

function buildTree(profile: CpuProfile): Tree {
  const nodesById = new Map<number, CpuProfileNode>();
  const parents = new Map<number, CpuProfileNode>();
  for (const node of profile.nodes) {
    nodesById.set(node.id, node);
    for (const childId of node.children ?? []) {
      parents.set(childId, node);
    }
  }
  return { nodesById, parents };
}

function chargeSample(tree: Tree, leaf: CpuProfileNode, ownPluginId: string): FreezeCulprit | null {
  const leafCategory = classifyCallFrame(leaf.callFrame);
  switch (leafCategory.kind) {
    case 'garbageCollector': {
      return { kind: 'garbageCollector' };
    }
    case 'idle':
    case 'program':
    case 'root': {
      return null;
    }
    default: {
      break;
    }
  }

  let scriptedCategory: FrameCategory | null = null;
  for (let node: CpuProfileNode | null = leaf; node; node = getParentNode(tree, node)) {
    const category = classifyCallFrame(node.callFrame);
    if (category.kind === 'plugin' && category.pluginId !== ownPluginId) {
      return { kind: 'plugin', pluginId: category.pluginId };
    }
    if (scriptedCategory === null && category.kind !== 'builtIn' && category.kind !== 'root') {
      scriptedCategory = category;
    }
  }

  switch (scriptedCategory?.kind) {
    case 'obsidian': {
      return { kind: 'obsidian' };
    }
    case 'plugin': {
      return { kind: 'plugin', pluginId: scriptedCategory.pluginId };
    }
    default: {
      return { kind: 'other' };
    }
  }
}

function getHeaviestStack(tree: Tree, timeByNode: ReadonlyMap<CpuProfileNode, number>): string[] {
  let heaviest: CpuProfileNode | null = null;
  let heaviestTime = -1;
  for (const [node, time] of timeByNode) {
    if (!(time > heaviestTime)) {
      continue;
    }

    heaviest = node;
    heaviestTime = time;
  }

  const frames: string[] = [];
  for (let node = heaviest; node && frames.length < MAX_STACK_FRAMES; node = getParentNode(tree, node)) {
    if (classifyCallFrame(node.callFrame).kind === 'root') {
      break;
    }
    frames.push(formatStackFrame(node.callFrame));
  }
  return frames;
}

function getParentNode(tree: Tree, node: CpuProfileNode): CpuProfileNode | null {
  return tree.parents.get(node.id) ?? null;
}

function shortenScriptUrl(url: string): string {
  const encodedPluginId = PROTOCOL_PLUGIN_URL_REGEXP.exec(url)?.groups?.['EncodedPluginId'];
  if (encodedPluginId !== undefined) {
    try {
      return `plugin:${decodeURIComponent(encodedPluginId)}`;
    } catch {
      return `plugin:${encodedPluginId}`;
    }
  }
  return url.startsWith(OBSIDIAN_URL_PREFIX) ? url.slice(OBSIDIAN_URL_PREFIX.length) : url;
}
