// The `Profiler` domain of one debugger session has one recording at a time: a second `Profiler.start` is a no-op, and
// either client's `Profiler.stop` ends the recording for both. The freeze profiler records in the background all the
// time, so a recording someone starts by hand asks it to step aside first, and it resumes afterwards.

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

/**
 * Registers the background recording of a debugger.
 *
 * @param rendererDebugger - The debugger.
 * @param backgroundProfiler - The recording.
 * @returns The unregister.
 */
export function registerBackgroundProfiler(rendererDebugger: RendererDebugger, backgroundProfiler: BackgroundProfiler): () => void {
  backgroundProfilers.set(rendererDebugger, backgroundProfiler);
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
  const backgroundProfiler = backgroundProfilers.get(rendererDebugger);
  await backgroundProfiler?.pause();
  try {
    return await record();
  } finally {
    backgroundProfiler?.resume();
  }
}
