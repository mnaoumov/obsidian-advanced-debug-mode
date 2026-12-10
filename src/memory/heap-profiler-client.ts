// Chromium's sampling heap profiler, reached through Electron's `webContents.debugger` on the window's own renderer.
// The renderer cannot use `node:inspector` for this: its Node.js has no inspector agent, so the profiler is driven over
// the DevTools protocol from the main process, through `@electron/remote`, which Obsidian puts on every window.

import type { InteropElectronModule } from '@obsidian-typings/obsidian-public-latest';

import type { SamplingHeapProfile } from './allocation-profile.ts';

/**
 * Starts and stops Chromium's sampling heap profiler.
 */
export interface HeapProfilerClient {
  readonly startSampling: () => Promise<void>;
  readonly stopSampling: () => Promise<SamplingHeapProfile>;
}

// The part of Electron's `Debugger` this plugin uses.
interface ElectronDebugger {
  readonly attach: (protocolVersion?: string) => void;
  readonly detach: () => void;
  readonly isAttached: () => boolean;
  readonly sendCommand: (method: string, commandParams?: object) => Promise<unknown>;
}

interface StopSamplingResult {
  readonly profile: SamplingHeapProfile;
}

interface WebContentsWithDebugger {
  readonly debugger: ElectronDebugger;
}

// The average bytes between two samples. Chromium's default; a sample costs a stack walk, so this keeps the overhead low.
const SAMPLING_INTERVAL_IN_BYTES = 32_768;

/**
 * Drives the profiler through `webContents.debugger`. It attaches on the first start and detaches on the stop that
 * follows only when it attached itself, so it leaves a debugger that someone else attached alone.
 */
export class DebuggerHeapProfilerClient implements HeapProfilerClient {
  private hasAttached = false;

  public constructor(private readonly electronDebugger: ElectronDebugger) {}

  public async startSampling(): Promise<void> {
    if (!this.electronDebugger.isAttached()) {
      this.electronDebugger.attach();
      this.hasAttached = true;
    }

    await this.electronDebugger.sendCommand('HeapProfiler.enable');
    // Objects the GC already collected are kept in the profile: what kills the renderer is the churn, which is garbage by the time the profile is read.
    await this.electronDebugger.sendCommand('HeapProfiler.startSampling', {
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
      samplingInterval: SAMPLING_INTERVAL_IN_BYTES
    });
  }

  public async stopSampling(): Promise<SamplingHeapProfile> {
    const result = await this.electronDebugger.sendCommand('HeapProfiler.stopSampling') as StopSamplingResult;
    if (this.hasAttached) {
      this.hasAttached = false;
      this.electronDebugger.detach();
    }

    return result.profile;
  }
}

/**
 * The client for a window's renderer, or `null` where Electron's `remote` is not there: on mobile, or in a window
 * Obsidian did not set up.
 */
export function createHeapProfilerClient(win: Window): HeapProfilerClient | null {
  const electron = win.electron as Partial<InteropElectronModule> | undefined;
  const webContents = electron?.remote?.getCurrentWebContents() as Partial<WebContentsWithDebugger> | undefined;
  return webContents?.debugger ? new DebuggerHeapProfilerClient(webContents.debugger) : null;
}
