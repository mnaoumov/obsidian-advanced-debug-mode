// Records this window's renderer all the time, in short segments: `Profiler.stop` hands over what was recorded since
// the last start, and `Profiler.start` begins the next segment at once. A segment that spans a freeze simply ends late,
// because its timer cannot fire while the renderer is blocked, so a freeze is never cut in two by the rotation.

import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { noopAsync } from '@mnaoumov/typescript-lib/function';

import type { CpuProfile } from '../cpu-profile/cpu-profile.ts';
import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';

import { registerBackgroundProfiler } from '../diagnostics/profiler-lease.ts';
import { acquireDebuggerAttachment } from '../diagnostics/renderer-debugger.ts';

/**
 * One segment of the rolling profile.
 */
export interface ProfileSegment {
  readonly profile: CpuProfile;
  // When the segment started, in milliseconds since the epoch.
  readonly timestamp: number;
  // How long `Profiler.stop` took to hand the segment over, part of the profiler's own cost.
  readonly transferInMilliseconds: number;
}

const HALF = 2;

interface ProfilerStopResult {
  readonly profile: CpuProfile;
}

interface RollingCpuProfilerConstructorParams {
  readonly debugger: RendererDebugger;
  // `Date.now()` unless a test passes its own clock.
  readonly now?: () => number;
  readonly onError: (error: unknown) => void;
  readonly onSegment: (segment: ProfileSegment) => void;
  // `performance.now()` unless a test passes its own clock.
  readonly performanceNow?: () => number;
  readonly samplingIntervalInMicroseconds: number;
  readonly segmentDurationInMilliseconds: number;
}

export class RollingCpuProfiler {
  private readonly cdp: RendererDebugger;
  private isPaused = false;
  private isRunning = false;
  private isSegmentRecording = false;
  private readonly now: () => number;
  private readonly onError: (error: unknown) => void;
  private readonly onSegment: (segment: ProfileSegment) => void;
  private operation: Promise<void> = noopAsync();
  private readonly performanceNow: () => number;
  private releaseAttachment: (() => void) | null = null;
  private readonly samplingIntervalInMicroseconds: number;
  private readonly segmentDurationInMilliseconds: number;
  private segmentTimestamp = 0;
  private timeoutId: null | number = null;
  private unregisterBackground: (() => void) | null = null;

  public constructor(params: RollingCpuProfilerConstructorParams) {
    this.cdp = params.debugger;
    this.now = params.now ?? ((): number => Date.now());
    this.onError = params.onError;
    this.onSegment = params.onSegment;
    this.performanceNow = params.performanceNow ?? ((): number => performance.now());
    this.samplingIntervalInMicroseconds = params.samplingIntervalInMicroseconds;
    this.segmentDurationInMilliseconds = params.segmentDurationInMilliseconds;
  }

  /**
   * Ends the current segment, handing it over, and starts no other until it is resumed.
   */
  public async pause(): Promise<void> {
    this.isPaused = true;
    this.clearTimer();
    await this.enqueue(() => this.stopSegment());
  }

  /**
   * Starts recording, until {@link stop}.
   */
  public async start(): Promise<void> {
    if (this.isRunning) {
      return;
    }

    this.isRunning = true;
    this.releaseAttachment = acquireDebuggerAttachment(this.cdp);
    this.unregisterBackground = registerBackgroundProfiler(this.cdp, {
      pause: () => this.pause(),
      resume: (): void => {
        this.resume();
      }
    });
    await this.enqueue(async () => {
      await this.cdp.sendCommand('Profiler.enable');
      await this.startSegment();
    });
  }

  /**
   * Stops recording, handing over the last segment.
   */
  public async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    this.isRunning = false;
    this.clearTimer();
    await this.enqueue(() => this.stopSegment());
    this.unregisterBackground?.();
    this.unregisterBackground = null;
    this.releaseAttachment?.();
    this.releaseAttachment = null;
  }

  private clearTimer(): void {
    if (this.timeoutId === null) {
      return;
    }

    window.clearTimeout(this.timeoutId);
    this.timeoutId = null;
  }

  // Runs one debugger operation after the previous one, so a rotation, a pause and a stop never interleave.
  private async enqueue(function_: () => Promise<void>): Promise<void> {
    const next = this.operation.then(function_).catch((error: unknown) => {
      this.fail(error);
    });
    this.operation = next;
    await next;
  }

  private fail(error: unknown): void {
    if (!this.isRunning) {
      return;
    }
    this.isRunning = false;
    this.clearTimer();
    this.isSegmentRecording = false;
    this.unregisterBackground?.();
    this.unregisterBackground = null;
    this.releaseAttachment?.();
    this.releaseAttachment = null;
    this.onError(error);
  }

  // Called only by a recording made by hand, after its `pause`. A profiler stopped meanwhile is unregistered, so it is
  // not resumed, and `startSegment` starts nothing for one that is not running anyway.
  private resume(): void {
    this.isPaused = false;
    invokeAsyncSafely(() => this.enqueue(() => this.startSegment()));
  }

  private async rotate(): Promise<void> {
    await this.stopSegment();
    await this.startSegment();
  }

  private scheduleRotation(): void {
    this.clearTimer();
    this.timeoutId = window.setTimeout(() => {
      this.timeoutId = null;
      invokeAsyncSafely(() => this.enqueue(() => this.rotate()));
    }, this.segmentDurationInMilliseconds);
  }

  private async startSegment(): Promise<void> {
    // Every start is queued after a stop, so only a stop or a pause queued in between can make it moot.
    if (!this.isRunning || this.isPaused) {
      return;
    }

    // Set before every start: a recording made by hand in between sets its own interval on the same session.
    await this.cdp.sendCommand('Profiler.setSamplingInterval', { interval: this.samplingIntervalInMicroseconds });
    const before = this.now();
    await this.cdp.sendCommand('Profiler.start');
    // The profile's own clock is not the wall clock; the middle of the start call is close enough for freezes of a
    // tenth of a second and more.
    this.segmentTimestamp = before + Math.round((this.now() - before) / HALF);
    this.isSegmentRecording = true;
    this.scheduleRotation();
  }

  private async stopSegment(): Promise<void> {
    if (!this.isSegmentRecording) {
      return;
    }

    this.isSegmentRecording = false;
    const before = this.performanceNow();
    const result = await this.cdp.sendCommand('Profiler.stop') as ProfilerStopResult;
    this.onSegment({ profile: result.profile, timestamp: this.segmentTimestamp, transferInMilliseconds: this.performanceNow() - before });
  }
}
