import type { Mock } from 'vitest';

import { noopAsync } from '@mnaoumov/typescript-lib/function';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { CpuProfile } from '../cpu-profile/cpu-profile.ts';
import type {
  DebuggerCommand,
  RendererDebugger
} from '../diagnostics/renderer-debugger.ts';
import type { ProfileSegment } from './rolling-cpu-profiler.ts';

import { withExclusiveProfiler } from '../diagnostics/profiler-lease.ts';
import { RollingCpuProfiler } from './rolling-cpu-profiler.ts';

const CLOCK_EXPRESSION = 'performance.now()';
const FIRST_KEEP_ALIVE = '"Advanced Debug Mode: freeze profiler"';
const SECOND_KEEP_ALIVE = '"Advanced Debug Mode: freeze profiler (2)"';
const SEGMENT = 10_000;
const WALL_START = 1_000_000;

interface EvaluateParams {
  readonly expression: string;
}

interface Harness {
  readonly cdp: MockDebugger;
  readonly clock: SimulatedClock;
  readonly onError: Mock<(error: unknown) => void>;
  readonly profiler: RollingCpuProfiler;
  readonly segments: ProfileSegment[];
}

interface MockDebugger extends RendererDebugger {
  readonly attach: Mock<(protocolVersion?: string) => void>;
  readonly detach: Mock<() => void>;
  // What each command costs the renderer, by its name; an evaluated expression goes by itself.
  readonly durations: Map<string, number>;
  readonly isDevToolsOpen: Mock<() => boolean>;
  // Every command but the clock readings; an evaluated expression goes by itself.
  readonly log: string[];
  // How long the renderer is busy before it gets to a batch.
  readonly waits: number[];
}

// The renderer's `performance.now()`, moved by the commands and, with the fake timers, by the wait for the next segment.
class SimulatedClock {
  private readonly base = Date.now();
  private spent = 0;

  public advance(milliseconds: number): void {
    this.spent += milliseconds;
  }

  public now(): number {
    return Date.now() - this.base + this.spent;
  }
}

function countStarts(cdp: MockDebugger): number {
  return cdp.log.filter((name) => name === 'Profiler.start').length;
}

function createDebugger(clock: SimulatedClock, failOn?: string): MockDebugger {
  let isAttached = false;
  let recordingStart = 0;
  const durations = new Map<string, number>();
  const log: string[] = [];
  const waits: number[] = [];

  function run({ method, params }: DebuggerCommand): unknown {
    const name = method === 'Runtime.evaluate' ? (params as EvaluateParams).expression : method;
    if (name === CLOCK_EXPRESSION) {
      return { result: { value: clock.now() } };
    }

    log.push(name);
    if (name === failOn) {
      throw new Error('detached');
    }

    const at = clock.now();
    clock.advance(durations.get(name) ?? 0);
    if (name === 'Profiler.start') {
      recordingStart = at;
    } else if (name === 'Profiler.stop') {
      const profile: CpuProfile = { endTime: at * 1000, nodes: [], startTime: recordingStart * 1000 };
      return { profile };
    }
    return {};
  }

  return {
    attach: vi.fn<(protocolVersion?: string) => void>(() => {
      isAttached = true;
    }),
    detach: vi.fn<() => void>(() => {
      isAttached = false;
    }),
    durations,
    isAttached: () => isAttached,
    isDevToolsOpen: vi.fn<() => boolean>(() => false),
    log,
    sendCommand: () => Promise.resolve({}),
    sendCommandsForJson: async (commands): Promise<string> => {
      // The commands run in the renderer later, not while they are being sent.
      await noopAsync();
      clock.advance(waits.shift() ?? 0);
      return JSON.stringify(commands.map((command) => run(command)));
    },
    waits
  };
}

function createHarness(failOn?: string): Harness {
  const clock = new SimulatedClock();
  const cdp = createDebugger(clock, failOn);
  const segments: ProfileSegment[] = [];
  const onError = vi.fn<(error: unknown) => void>();
  const profiler = new RollingCpuProfiler({
    debugger: cdp,
    now: (): number => WALL_START + clock.now(),
    onError,
    onSegment: (segment): void => {
      segments.push(segment);
    },
    performanceNow: (): number => clock.now(),
    samplingIntervalInMicroseconds: 5000,
    segmentDurationInMilliseconds: SEGMENT
  });
  return { cdp, clock, onError, profiler, segments };
}

function takeLog(cdp: MockDebugger): string[] {
  return cdp.log.splice(0);
}

describe('RollingCpuProfiler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should record in segments and hand each one over', async () => {
    const { cdp, profiler, segments } = createHarness();

    await profiler.start();
    expect(cdp.attach).toHaveBeenCalledWith('1.3');
    expect(takeLog(cdp)).toEqual(['Profiler.disable', 'Profiler.enable', 'Profiler.setSamplingInterval', `console.profile(${FIRST_KEEP_ALIVE})`, 'Profiler.start']);

    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(takeLog(cdp)).toEqual(['Profiler.stop', 'Profiler.start']);
    expect(segments).toEqual([{
      hadKeepAlive: true,
      ownTimeInMilliseconds: 0,
      profile: { endTime: 10_000_000, nodes: [], startTime: 0 },
      timestamp: WALL_START,
      unrecordedGapInMilliseconds: 0,
      waitInMilliseconds: 0
    }]);

    await profiler.stop();
    expect(takeLog(cdp)).toEqual(['Profiler.stop', 'Profiler.disable']);
    expect(segments).toHaveLength(2);
    expect(segments[1]?.timestamp).toBe(WALL_START + SEGMENT);
    expect(cdp.detach).toHaveBeenCalledOnce();

    await profiler.stop();
    expect(segments).toHaveLength(2);
  });

  it('should tell its own time from waiting for a busy window, and measure the gap between segments', async () => {
    const { cdp, profiler, segments } = createHarness();
    cdp.durations.set(`console.profile(${FIRST_KEEP_ALIVE})`, 800);
    cdp.durations.set('Profiler.stop', 5);
    cdp.durations.set('Profiler.start', 1);
    cdp.waits.push(20, 1500);

    await profiler.start();
    await vi.advanceTimersByTimeAsync(SEGMENT);
    // The first start and the first rotation: 800 + 1 and 5 + 1 ms of commands, behind 20 and 1500 ms of other code.
    expect(segments[0]).toMatchObject({ ownTimeInMilliseconds: 807, timestamp: WALL_START + 820, unrecordedGapInMilliseconds: 0, waitInMilliseconds: 1520 });

    await vi.advanceTimersByTimeAsync(SEGMENT);
    // The previous segment ended when its stop began, 5 ms before this one started.
    expect(segments[1]).toMatchObject({ ownTimeInMilliseconds: 6, unrecordedGapInMilliseconds: 5, waitInMilliseconds: 0 });
    await profiler.stop();
  });

  it('should replace the keep-alive profile every five minutes, beginning the next one first', async () => {
    const { cdp, profiler } = createHarness();
    await profiler.start();
    await vi.advanceTimersByTimeAsync(290_000);
    takeLog(cdp);

    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(takeLog(cdp)).toEqual([`console.profile(${SECOND_KEEP_ALIVE})`, `console.profileEnd(${FIRST_KEEP_ALIVE})`, 'Profiler.stop', 'Profiler.start']);

    await vi.advanceTimersByTimeAsync(290_000);
    takeLog(cdp);
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(takeLog(cdp).slice(0, 2)).toEqual([`console.profile(${FIRST_KEEP_ALIVE})`, `console.profileEnd(${SECOND_KEEP_ALIVE})`]);
    await profiler.stop();
  });

  it('should keep the keep-alive profile while DevTools is open, for an hour at most', async () => {
    const { cdp, profiler, segments } = createHarness();
    await profiler.start();
    cdp.isDevToolsOpen.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(3_590_000);
    expect(takeLog(cdp).filter((name) => name.startsWith('console.'))).toEqual([`console.profile(${FIRST_KEEP_ALIVE})`]);

    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(takeLog(cdp)).toEqual([`console.profileEnd(${FIRST_KEEP_ALIVE})`, 'Profiler.stop', 'Profiler.start']);
    // It ended with the segment that is handed over here.
    expect(segments.at(-1)?.hadKeepAlive).toBe(true);
    await profiler.stop();
    expect(segments.at(-1)?.hadKeepAlive).toBe(false);
  });

  it('should lengthen the segments while starts are expensive, until DevTools is closed', async () => {
    const { cdp, profiler, segments } = createHarness();
    expect(profiler.getCurrentSegmentDuration()).toBe(SEGMENT);
    cdp.isDevToolsOpen.mockReturnValue(true);
    cdp.durations.set('Profiler.start', 400);
    await profiler.start();
    expect(profiler.getCurrentSegmentDuration()).toBe(20_000);
    expect(takeLog(cdp)).toEqual(['Profiler.disable', 'Profiler.enable', 'Profiler.setSamplingInterval', 'Profiler.start']);

    // 400 ms is 2% of 20 s.
    await vi.advanceTimersByTimeAsync(19_999);
    expect(takeLog(cdp)).toEqual([]);
    cdp.durations.set('Profiler.start', 18_000);
    await vi.advanceTimersByTimeAsync(1);
    expect(takeLog(cdp)).toEqual(['Profiler.stop', 'Profiler.start']);
    expect(segments.map((segment) => segment.hadKeepAlive)).toEqual([false]);

    // 18 s is 2% of 15 minutes.
    expect(profiler.getCurrentSegmentDuration()).toBe(900_000);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(takeLog(cdp)).toEqual([]);

    // Closed in the middle of the segment, which then ends at the next check.
    cdp.isDevToolsOpen.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(takeLog(cdp)).toEqual([`console.profile(${FIRST_KEEP_ALIVE})`, 'Profiler.stop', 'Profiler.start']);
    expect(segments.map((segment) => segment.hadKeepAlive)).toEqual([false, false]);
    expect(profiler.getCurrentSegmentDuration()).toBe(SEGMENT);

    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(takeLog(cdp)).toEqual(['Profiler.stop', 'Profiler.start']);
    expect(segments.at(-1)?.hadKeepAlive).toBe(true);
    await profiler.stop();
  });

  it('should keep a segment to an hour, whatever a start cost', async () => {
    const { cdp, profiler } = createHarness();
    cdp.isDevToolsOpen.mockReturnValue(true);
    cdp.durations.set('Profiler.start', 1_000_000);
    await profiler.start();
    expect(profiler.getCurrentSegmentDuration()).toBe(3_600_000);
    await profiler.stop();
  });

  it('should not start twice', async () => {
    const { cdp, profiler } = createHarness();

    await profiler.start();
    await profiler.start();
    expect(countStarts(cdp)).toBe(1);
    await profiler.stop();
  });

  it('should step aside for a recording made by hand and resume after it', async () => {
    const { cdp, profiler, segments } = createHarness();
    await profiler.start();

    const result = await withExclusiveProfiler(cdp, () => {
      expect(segments).toHaveLength(1);
      expect(cdp.log.slice(-2)).toEqual(['Profiler.stop', 'Profiler.disable']);
      return Promise.resolve('manual');
    });
    expect(result).toBe('manual');
    await vi.advanceTimersByTimeAsync(0);
    expect(cdp.log.slice(-3)).toEqual(['Profiler.setSamplingInterval', `console.profile(${FIRST_KEEP_ALIVE})`, 'Profiler.start']);

    await profiler.stop();
    // Unregistered on stop: a later recording made by hand pauses nothing.
    const commandCount = cdp.log.length;
    await withExclusiveProfiler(cdp, () => noopAsync());
    expect(cdp.log).toHaveLength(commandCount);
  });

  it('should stay paused while a recording made by hand runs, and resume nothing once stopped', async () => {
    const { cdp, profiler } = createHarness();
    await profiler.start();
    await withExclusiveProfiler(cdp, async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(countStarts(cdp)).toBe(1);
      await profiler.stop();
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(countStarts(cdp)).toBe(1);
  });

  it('should record nothing while a recording that was running first goes on, and start after it', async () => {
    const { cdp, profiler } = createHarness();
    await withExclusiveProfiler(cdp, async () => {
      await profiler.start();
      expect(cdp.log).toEqual([]);
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(countStarts(cdp)).toBe(1);
    await profiler.stop();
  });

  it('should not start the next segment when stopped while a rotation is queued', async () => {
    const { cdp, profiler } = createHarness();
    await profiler.start();
    vi.advanceTimersToNextTimer();
    await profiler.stop();
    expect(countStarts(cdp)).toBe(1);
  });

  it('should read the clocks by default', async () => {
    const cdp = createDebugger(new SimulatedClock());
    const segments: ProfileSegment[] = [];
    const profiler = new RollingCpuProfiler({
      debugger: cdp,
      onError: vi.fn(),
      onSegment: (segment): void => {
        segments.push(segment);
      },
      samplingIntervalInMicroseconds: 5000,
      segmentDurationInMilliseconds: 10_000
    });

    await profiler.start();
    await profiler.stop();
    expect(segments[0]?.timestamp).toBeGreaterThan(0);
    expect(segments[0]?.waitInMilliseconds).toBeGreaterThanOrEqual(0);
  });

  it('should report a failure once, let go of the debugger and stop', async () => {
    const { cdp, onError, profiler } = createHarness('Profiler.start');

    await profiler.start();
    expect(onError).toHaveBeenCalledOnce();
    expect(cdp.detach).toHaveBeenCalledOnce();

    await profiler.stop();
    expect(onError).toHaveBeenCalledOnce();
  });

  it('should not report a failure while stopping', async () => {
    const { onError, profiler } = createHarness('Profiler.stop');

    await profiler.start();
    await profiler.stop();
    expect(onError).not.toHaveBeenCalled();
  });
});
