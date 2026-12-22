// Records a CPU profile of this window's renderer through the Chrome DevTools Protocol, which Electron exposes as
// `webContents.debugger`.

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { CpuProfile } from './cpu-profile.ts';

import { withExclusiveProfiler } from '../diagnostics/profiler-lease.ts';
import { acquireDebuggerAttachment } from '../diagnostics/renderer-debugger.ts';

// V8's own default, set again because the session keeps the interval the freeze profiler last set.
const DEFAULT_SAMPLING_INTERVAL_IN_MICROSECONDS = 1000;

interface ProfilerStopResult {
  readonly profile: CpuProfile;
}

interface RecordCpuProfileParams {
  readonly debugger: RendererDebugger;
  readonly durationInMilliseconds: number;
  // Called once `Profiler.start` has returned, so a caller can wait for the recording to be running.
  readonly onStarted?: () => void;
  // Ends the recording early; the profile up to that moment is still returned.
  readonly signal: AbortSignal;
}

/**
 * Records a CPU profile for a while, or until the signal aborts.
 *
 * It holds an attachment of the debugger for the recording, shared with the allocation sampler, so the debugger is
 * detached only when neither needs it and only if this plugin attached it. DevTools being open does not count:
 * Chromium lets both clients in at once.
 *
 * @param params - The debugger, how long to record and the signal that ends it early.
 * @returns The profile.
 */
export async function recordCpuProfile(params: RecordCpuProfileParams): Promise<CpuProfile> {
  const { debugger: cdp, durationInMilliseconds, onStarted, signal } = params;
  // The freeze profiler, when it runs, records on the same session at a coarser interval, so it steps aside here.
  return withExclusiveProfiler(cdp, async () => {
    const releaseAttachment = acquireDebuggerAttachment(cdp);

    try {
      await cdp.sendCommand('Profiler.enable');
      await cdp.sendCommand('Profiler.setSamplingInterval', { interval: DEFAULT_SAMPLING_INTERVAL_IN_MICROSECONDS });
      await cdp.sendCommand('Profiler.start');
      onStarted?.();
      // An abort only ends the wait early, so the profile recorded up to then is still returned.
      await waitOrAbort(durationInMilliseconds, signal);
      // As JSON: a profile read through `@electron/remote`'s proxies costs a blocking round trip per property.
      const [result] = JSON.parse(await cdp.sendCommandsForJson([{ method: 'Profiler.stop' }])) as [ProfilerStopResult];
      return result.profile;
    } finally {
      releaseAttachment();
    }
  });
}

async function waitOrAbort(durationInMilliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return;
  }

  await new Promise<void>((resolve) => {
    const timeoutId = window.setTimeout(done, durationInMilliseconds);
    signal.addEventListener('abort', done, { once: true });
    function done(): void {
      window.clearTimeout(timeoutId);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}
