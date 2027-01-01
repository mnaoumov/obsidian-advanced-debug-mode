// Records this window's renderer all the time, in short segments: `Profiler.stop` hands over what was recorded since
// the last start, and `Profiler.start` begins the next segment at once. A segment that spans a freeze simply ends late,
// because its timer cannot fire while the renderer is blocked, so a freeze is never cut in two by the rotation.
//
// Three things keep it cheap and whole, each measured in the desktop app:
// - The stop and the next start are sent together, so the renderer runs them one after the other. Waiting for the stop's
//   result first left whatever ran in between unrecorded.
// - A second profile, the keep-alive, runs across the segments. V8 blocks the renderer when a profile starts and none is
//   running, for longer the larger the heap is (0.7 to 1.0 s at 390 MB). With another one running, a start takes under
//   1 ms. The protocol gives a session one `Profiler.start`, so the keep-alive is a `console.profile`.
// - Clock readings on both sides of the commands tell the time the renderer spent on them from the time they waited for
//   a busy renderer.

import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { noopAsync } from '@mnaoumov/typescript-lib/function';

import type { CpuProfile } from '../cpu-profile/cpu-profile.ts';
import type {
  DebuggerCommand,
  RendererDebugger
} from '../diagnostics/renderer-debugger.ts';

import { registerBackgroundProfiler } from '../diagnostics/profiler-lease.ts';
import { acquireDebuggerAttachment } from '../diagnostics/renderer-debugger.ts';

/**
 * One segment of the rolling profile.
 */
export interface ProfileSegment {
  // Whether the keep-alive ran beside the segment. Without it each start blocks the renderer, so segments are stretched.
  readonly hadKeepAlive: boolean;
  // The time the renderer spent on starting, stopping and handing over the segment: the profiler's own cost, without the
  // sampling.
  readonly ownTimeInMilliseconds: number;
  readonly profile: CpuProfile;
  // When the segment started, in milliseconds since the epoch.
  readonly timestamp: number;
  // The time between the end of the previous segment and the start of this one, which no segment holds; 0 for the first.
  readonly unrecordedGapInMilliseconds: number;
  // How long the commands and their results waited while the renderer ran other code. It costs nothing.
  readonly waitInMilliseconds: number;
}

interface ClockResult {
  readonly result: ClockValue;
}

interface ClockValue {
  readonly value: number;
}

interface CommandBatch {
  // The reading right before the batch's last command.
  readonly lastCommandClock: number;
  readonly ownTimeInMilliseconds: number;
  readonly results: readonly unknown[];
  readonly waitInMilliseconds: number;
}

interface KeepAlive {
  readonly startedAt: number;
  readonly title: string;
}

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

interface RollingCpuProfilerHandOverParams {
  readonly batch: CommandBatch;
  readonly hadKeepAlive: boolean;
  // Where the result of `Profiler.stop` stands in the batch.
  readonly stopIndex: number;
  readonly timestamp: number;
}

// Always the same text, so V8 finds it in its compilation cache instead of adding a script each time.
const CLOCK_COMMAND = createEvaluateCommand('performance.now()');
// Two names in turn, for the same reason.
const KEEP_ALIVE_TITLES = ['Advanced Debug Mode: freeze profiler', 'Advanced Debug Mode: freeze profiler (2)'] as const;
// The keep-alive collects samples nobody reads, so it is replaced now and then.
const KEEP_ALIVE_RENEWAL_IN_MILLISECONDS = 300_000;
// It cannot be replaced while DevTools is open; past this age it is ended all the same, to bound its memory.
const KEEP_ALIVE_MAX_AGE_IN_MILLISECONDS = 3_600_000;
// Without a keep-alive each start is expensive, so segments grow until the starts take at most this share of the time.
const MAX_OWN_TIME_SHARE = 0.02;
// Bounds the samples a segment collects, and a wrong cost reading. It defeats the share only past 72 s per start.
const MAX_SEGMENT_DURATION_IN_MILLISECONDS = 3_600_000;
const MICROSECONDS_PER_MILLISECOND = 1000;

export class RollingCpuProfiler {
  private readonly cdp: RendererDebugger;
  private isPaused = false;
  private isRunning = false;
  private isSegmentRecording = false;
  private keepAlive: KeepAlive | null = null;
  private readonly now: () => number;
  private readonly onError: (error: unknown) => void;
  private readonly onSegment: (segment: ProfileSegment) => void;
  private operation: Promise<void> = noopAsync();
  // What the start of the first segment cost, charged to that segment when it ends.
  private pendingOwnTimeInMilliseconds = 0;
  private pendingWaitInMilliseconds = 0;
  private readonly performanceNow: () => number;
  // On the profile's own clock, in microseconds.
  private previousEndTime: null | number = null;
  private releaseAttachment: (() => void) | null = null;
  private readonly samplingIntervalInMicroseconds: number;
  // How long the current segment is to last, unless DevTools is closed before.
  private segmentDuration: number;
  private readonly segmentDurationInMilliseconds: number;
  // On the clock of `performanceNow`.
  private segmentEndsAt = 0;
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
    this.segmentDuration = params.segmentDurationInMilliseconds;
  }

  /**
   * How long the current segment is to last: longer than asked for while there is no keep-alive and starts are expensive.
   *
   * @returns The duration, in milliseconds.
   */
  public getCurrentSegmentDuration(): number {
    return this.segmentDuration;
  }

  /**
   * Ends the current segment, handing it over, and starts no other until it is resumed.
   */
  public async pause(): Promise<void> {
    this.isPaused = true;
    this.clearTimer();
    await this.enqueue(() => this.endRecording());
  }

  /**
   * Starts recording, until {@link stop}.
   */
  public async start(): Promise<void> {
    if (this.isRunning) {
      return;
    }

    this.isRunning = true;
    this.previousEndTime = null;
    this.releaseAttachment = acquireDebuggerAttachment(this.cdp);
    this.unregisterBackground = registerBackgroundProfiler(this.cdp, {
      pause: () => this.pause(),
      resume: (): void => {
        this.resume();
      }
    });
    await this.enqueue(() => this.beginRecording());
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
    await this.enqueue(() => this.endRecording());
    this.unregisterBackground?.();
    this.unregisterBackground = null;
    this.releaseAttachment?.();
    this.releaseAttachment = null;
  }

  private async beginRecording(): Promise<void> {
    // Every start is queued after a stop, so only a stop or a pause queued in between can make it moot.
    if (!this.isRunning || this.isPaused) {
      return;
    }

    const batch = await this.sendBatch([
      // Ends what a recording that was cut off, by a reload of the window for example, left running in this session:
      // the interval cannot be set while a profile runs.
      { method: 'Profiler.disable' },
      { method: 'Profiler.enable' },
      // Set before every start: a recording made by hand in between sets its own interval on the same session.
      { method: 'Profiler.setSamplingInterval', params: { interval: this.samplingIntervalInMicroseconds } },
      ...this.updateKeepAlive(),
      { method: 'Profiler.start' }
    ]);
    this.pendingOwnTimeInMilliseconds = batch.ownTimeInMilliseconds;
    this.pendingWaitInMilliseconds = batch.waitInMilliseconds;
    this.onSegmentStarted(batch);
  }

  private clearTimer(): void {
    if (this.timeoutId === null) {
      return;
    }

    window.clearTimeout(this.timeoutId);
    this.timeoutId = null;
  }

  private async endRecording(): Promise<void> {
    if (!this.isSegmentRecording) {
      return;
    }

    // A rotation that was running when the stop came has scheduled the next one.
    this.clearTimer();
    this.isSegmentRecording = false;
    const isHadKeepAlive = this.keepAlive !== null;
    this.keepAlive = null;
    // The disable ends the keep-alive in this session alone, and throws its samples away.
    const batch = await this.sendBatch([{ method: 'Profiler.stop' }, { method: 'Profiler.disable' }]);
    this.handOver({ batch, hadKeepAlive: isHadKeepAlive, stopIndex: 0, timestamp: this.segmentTimestamp });
  }

  // Runs one debugger operation after the previous one, so a rotation, a pause and a stop never interleave.
  private async enqueue(function_: () => Promise<void>): Promise<void> {
    const next = this.operation.then(function_).catch((error) => {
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
    this.keepAlive = null;
    this.unregisterBackground?.();
    this.unregisterBackground = null;
    this.releaseAttachment?.();
    this.releaseAttachment = null;
    this.onError(error);
  }

  private handOver({ batch, hadKeepAlive, stopIndex, timestamp }: RollingCpuProfilerHandOverParams): void {
    const { profile } = batch.results[stopIndex] as ProfilerStopResult;
    const unrecordedGapInMilliseconds = this.previousEndTime === null ? 0 : Math.max(0, profile.startTime - this.previousEndTime) / MICROSECONDS_PER_MILLISECOND;
    this.previousEndTime = profile.endTime;
    const ownTimeInMilliseconds = this.pendingOwnTimeInMilliseconds + batch.ownTimeInMilliseconds;
    const waitInMilliseconds = this.pendingWaitInMilliseconds + batch.waitInMilliseconds;
    this.pendingOwnTimeInMilliseconds = 0;
    this.pendingWaitInMilliseconds = 0;
    this.onSegment({ hadKeepAlive, ownTimeInMilliseconds, profile, timestamp, unrecordedGapInMilliseconds, waitInMilliseconds });
  }

  private onSegmentStarted(batch: CommandBatch): void {
    this.segmentTimestamp = Math.round(this.now() - (this.performanceNow() - batch.lastCommandClock));
    this.isSegmentRecording = true;
    this.segmentDuration = this.keepAlive
      ? this.segmentDurationInMilliseconds
      : Math.min(Math.max(this.segmentDurationInMilliseconds, batch.ownTimeInMilliseconds / MAX_OWN_TIME_SHARE), MAX_SEGMENT_DURATION_IN_MILLISECONDS);
    this.segmentEndsAt = this.performanceNow() + this.segmentDuration;
    this.scheduleRotation();
  }

  // Called only by a recording made by hand, after its `pause`. A profiler stopped meanwhile is unregistered, so it is
  // not resumed, and `beginRecording` starts nothing for one that is not running anyway.
  private resume(): void {
    this.isPaused = false;
    invokeAsyncSafely(() => this.enqueue(() => this.beginRecording()));
  }

  private async rotate(): Promise<void> {
    if (!this.isRunning || this.isPaused) {
      await this.endRecording();
      return;
    }

    // Before the stop: a keep-alive begun while the segment still records costs nothing.
    const isHadKeepAlive = this.keepAlive !== null;
    const keepAliveCommands = this.updateKeepAlive();
    const timestamp = this.segmentTimestamp;
    const batch = await this.sendBatch([...keepAliveCommands, { method: 'Profiler.stop' }, { method: 'Profiler.start' }]);
    // Before the hand-over, so its analysis is on the next segment's clock already.
    this.onSegmentStarted(batch);
    this.handOver({ batch, hadKeepAlive: isHadKeepAlive, stopIndex: keepAliveCommands.length, timestamp });
  }

  // A stretched segment ends as soon as DevTools is closed: the keep-alive can begin while it still records, so its
  // rotation and every later one are cheap.
  private async rotateWhenDue(): Promise<void> {
    if (!this.keepAlive && this.performanceNow() < this.segmentEndsAt && this.cdp.isDevToolsOpen()) {
      this.scheduleRotation();
      return;
    }
    await this.rotate();
  }

  // The timer fires every segment duration asked for, also within a stretched segment, to see whether DevTools is closed.
  private scheduleRotation(): void {
    this.clearTimer();
    this.timeoutId = window.setTimeout(() => {
      this.timeoutId = null;
      invokeAsyncSafely(() => this.enqueue(() => this.rotateWhenDue()));
    }, Math.min(this.segmentDurationInMilliseconds, this.segmentEndsAt - this.performanceNow()));
  }

  // Sends the commands in one go between clock readings. The renderer runs them in order on its main thread, so the time
  // between the first and the last reading is what they took, and the rest of the elapsed time is waiting.
  private async sendBatch(commands: readonly DebuggerCommand[]): Promise<CommandBatch> {
    const startedAt = this.performanceNow();
    const resultsPromise = this.cdp.sendCommandsForJson([CLOCK_COMMAND, ...commands.slice(0, -1), CLOCK_COMMAND, ...commands.slice(-1), CLOCK_COMMAND]);
    // `@electron/remote` sends synchronously, so the renderer is blocked up to here.
    const sentAt = this.performanceNow();
    const json = await resultsPromise;
    const receivedAt = this.performanceNow();
    const results = JSON.parse(json) as unknown[];
    const parsedAt = this.performanceNow();

    const lastClock = getClock(results.pop());
    const lastResult = results.pop();
    const lastCommandClock = getClock(results.pop());
    const firstClock = getClock(results.shift());
    const sendTime = sentAt - startedAt;
    const commandTime = lastClock - firstClock;
    return {
      lastCommandClock,
      ownTimeInMilliseconds: sendTime + commandTime + parsedAt - receivedAt,
      results: [...results, lastResult],
      waitInMilliseconds: Math.max(0, receivedAt - sentAt - commandTime)
    };
  }

  // The commands that begin, replace or end the keep-alive, when one of them is due. It never begins while DevTools is
  // open: every session with the profiler enabled gets a `console.profile`, so DevTools would report it to the user.
  private updateKeepAlive(): DebuggerCommand[] {
    const previous = this.keepAlive;
    const age = previous ? this.now() - previous.startedAt : 0;
    if (previous && age < KEEP_ALIVE_RENEWAL_IN_MILLISECONDS) {
      return [];
    }

    const commands: DebuggerCommand[] = [];
    if (!this.cdp.isDevToolsOpen()) {
      const title = previous?.title === KEEP_ALIVE_TITLES[0] ? KEEP_ALIVE_TITLES[1] : KEEP_ALIVE_TITLES[0];
      this.keepAlive = { startedAt: this.now(), title };
      commands.push(createEvaluateCommand(`console.profile(${JSON.stringify(title)})`));
    } else if (age >= KEEP_ALIVE_MAX_AGE_IN_MILLISECONDS) {
      this.keepAlive = null;
    }

    if (previous && this.keepAlive !== previous) {
      commands.push(createEvaluateCommand(`console.profileEnd(${JSON.stringify(previous.title)})`));
    }
    return commands;
  }
}

function createEvaluateCommand(expression: string): DebuggerCommand {
  return { method: 'Runtime.evaluate', params: { expression, returnByValue: true } };
}

function getClock(result: unknown): number {
  return (result as ClockResult).result.value;
}
