// The `Profiler` domain of one debugger session has one recording at a time: a second `Profiler.start` is a no-op, and
// either client's `Profiler.stop` ends the recording for both. The freeze profiler records in the background all the
// time, so a recording someone starts by hand asks it to step aside first, and it resumes afterwards. A background
// recording that registers while such a recording runs, as the freeze profiler does when it loads during a profiled
// startup, is paused at once and resumed with the others.

import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';

import type { RendererDebugger } from './renderer-debugger.ts';

/**
 * A recording that runs in the background and can step aside.
 */
export interface BackgroundProfiler {
  // Ends the current segment and does not start another until `resume`.
  readonly pause: () => Promise<void>;
  readonly resume: () => void;
}

const backgroundProfilers = new WeakMap<RendererDebugger, BackgroundProfiler>();
const exclusiveRecordingCounts = new WeakMap<RendererDebugger, number>();

/**
 * Registers the background recording of a debugger. While a recording of its own runs on that debugger, the
 * background recording is paused straight away.
 *
 * @param rendererDebugger - The debugger.
 * @param backgroundProfiler - The recording.
 * @returns The unregister.
 */
export function registerBackgroundProfiler(rendererDebugger: RendererDebugger, backgroundProfiler: BackgroundProfiler): () => void {
  backgroundProfilers.set(rendererDebugger, backgroundProfiler);
  if (isExclusiveRecordingRunning(rendererDebugger)) {
    // The pause takes effect synchronously: the recording starts no segment until it is resumed.
    invokeAsyncSafely(() => backgroundProfiler.pause());
  }
  return (): void => {
    if (backgroundProfilers.get(rendererDebugger) === backgroundProfiler) {
      backgroundProfilers.delete(rendererDebugger);
    }
  };
}

/**
 * Runs a recording of its own with the background recording paused.
 *
 * @param rendererDebugger - The debugger.
 * @param record - The recording.
 * @returns What the recording returns.
 */
export async function withExclusiveProfiler<T>(rendererDebugger: RendererDebugger, record: () => Promise<T>): Promise<T> {
  exclusiveRecordingCounts.set(rendererDebugger, getExclusiveRecordingCount(rendererDebugger) + 1);
  try {
    await backgroundProfilers.get(rendererDebugger)?.pause();
    return await record();
  } finally {
    const count = getExclusiveRecordingCount(rendererDebugger) - 1;
    exclusiveRecordingCounts.set(rendererDebugger, count);
    // Looked up again: the background recording may have registered while this one ran.
    if (count === 0) {
      backgroundProfilers.get(rendererDebugger)?.resume();
    }
  }
}

function getExclusiveRecordingCount(rendererDebugger: RendererDebugger): number {
  return exclusiveRecordingCounts.get(rendererDebugger) ?? 0;
}

function isExclusiveRecordingRunning(rendererDebugger: RendererDebugger): boolean {
  return getExclusiveRecordingCount(rendererDebugger) > 0;
}
