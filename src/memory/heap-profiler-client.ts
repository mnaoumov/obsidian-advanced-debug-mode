// Chromium's heap profiler, reached through Electron's `webContents.debugger` on the window's own renderer.
// The renderer cannot use `node:inspector` for this: its Node.js has no inspector agent, so the profiler is driven over
// the DevTools protocol from the main process, through `@electron/remote`, which Obsidian puts on every window.

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { SamplingHeapProfile } from './allocation-profile.ts';

import {
  acquireDebuggerAttachment,
  getWindowDebugger
} from '../diagnostics/renderer-debugger.ts';

/**
 * Starts and stops Chromium's sampling heap profiler, and collects garbage through it.
 */
export interface HeapProfilerClient {
  // A full collection, without `--expose-gc`.
  readonly collectGarbage: () => Promise<void>;
  readonly startSampling: () => Promise<void>;
  readonly stopSampling: () => Promise<SamplingHeapProfile>;
}

interface StopSamplingResult {
  readonly profile: SamplingHeapProfile;
}

// The average bytes between two samples. Chromium's default; a sample costs a stack walk, so this keeps the overhead low.
const SAMPLING_INTERVAL_IN_BYTES = 32_768;

/**
 * Drives the profiler through `webContents.debugger`. It holds an attachment from a start to the stop that follows,
 * shared with the CPU profile, so the debugger is detached only when neither needs it and only if this plugin
 * attached it.
 */
export class DebuggerHeapProfilerClient implements HeapProfilerClient {
  private releaseAttachment: (() => void) | null = null;

  public constructor(private readonly electronDebugger: RendererDebugger) {}

  public async collectGarbage(): Promise<void> {
    const releaseAttachment = acquireDebuggerAttachment(this.electronDebugger);
    try {
      await this.electronDebugger.sendCommand('HeapProfiler.collectGarbage');
    } finally {
      releaseAttachment();
    }
  }

  public async startSampling(): Promise<void> {
    this.releaseAttachment ??= acquireDebuggerAttachment(this.electronDebugger);

    await this.electronDebugger.sendCommand('HeapProfiler.enable');
    // Objects the GC already collected are kept in the profile: what kills the renderer is the churn, which is garbage by the time the profile is read.
    await this.electronDebugger.sendCommand('HeapProfiler.startSampling', {
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
      samplingInterval: SAMPLING_INTERVAL_IN_BYTES
    });
  }

  public async stopSampling(): Promise<SamplingHeapProfile> {
    try {
      // As JSON: a profile read through `@electron/remote`'s proxies costs a blocking round trip per property.
      const [result] = JSON.parse(await this.electronDebugger.sendCommandsForJson([{ method: 'HeapProfiler.stopSampling' }])) as [StopSamplingResult];
      return result.profile;
    } finally {
      this.releaseAttachment?.();
      this.releaseAttachment = null;
    }
  }
}

/**
 * The client for a window's renderer, or `null` where Electron's `remote` is not there: on mobile, or in a window
 * Obsidian did not set up.
 *
 * @param win - The window.
 * @returns The client.
 */
export function createHeapProfilerClient(win: Window): HeapProfilerClient | null {
  const rendererDebugger = getWindowDebugger(win);
  return rendererDebugger ? new DebuggerHeapProfilerClient(rendererDebugger) : null;
}
