// Records a CPU profile of this window's renderer through the Chrome DevTools Protocol, which Electron exposes as
// `webContents.debugger`.

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { CpuProfile } from './cpu-profile.ts';

import { acquireDebuggerAttachment } from '../diagnostics/renderer-debugger.ts';

interface ProfilerStopResult {
  readonly profile: CpuProfile;
}

interface RecordCpuProfileParams {
  readonly debugger: RendererDebugger;
  readonly durationInMilliseconds: number;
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
  const { debugger: cdp, durationInMilliseconds, signal } = params;
  const releaseAttachment = acquireDebuggerAttachment(cdp);

  try {
    await cdp.sendCommand('Profiler.enable');
    await cdp.sendCommand('Profiler.start');
    // An abort only ends the wait early, so the profile recorded up to then is still returned.
    await waitOrAbort(durationInMilliseconds, signal);
    const result = await cdp.sendCommand('Profiler.stop') as ProfilerStopResult;
    return result.profile;
  } finally {
    releaseAttachment();
  }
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
