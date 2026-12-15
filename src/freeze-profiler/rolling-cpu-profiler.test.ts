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
import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { ProfileSegment } from './rolling-cpu-profiler.ts';

import { withExclusiveProfiler } from '../diagnostics/profiler-lease.ts';
import { RollingCpuProfiler } from './rolling-cpu-profiler.ts';

interface Harness {
  readonly cdp: MockDebugger;
  readonly onError: Mock<(error: unknown) => void>;
  readonly profiler: RollingCpuProfiler;
  readonly segments: ProfileSegment[];
}

interface MockDebugger extends RendererDebugger {
  readonly attach: Mock<(protocolVersion?: string) => void>;
  readonly detach: Mock<() => void>;
  readonly sendCommand: Mock<(method: string, commandParams?: object) => Promise<unknown>>;
}

function createDebugger(failOn?: string): MockDebugger {
  let isAttached = false;
  let stopCount = 0;
  return {
    attach: vi.fn<(protocolVersion?: string) => void>(() => {
      isAttached = true;
    }),
    detach: vi.fn<() => void>(() => {
      isAttached = false;
    }),
    isAttached: () => isAttached,
    sendCommand: vi.fn<(method: string, commandParams?: object) => Promise<unknown>>((method: string) => {
      if (method === failOn) {
        return Promise.reject(new Error('detached'));
      }
      if (method === 'Profiler.stop') {
        stopCount++;
        const profile: CpuProfile = { endTime: stopCount, nodes: [], startTime: 0 };
        return Promise.resolve({ profile });
      }
      return Promise.resolve({});
    })
  };
}

function createHarness(failOn?: string): Harness {
  const cdp = createDebugger(failOn);
  const segments: ProfileSegment[] = [];
  const onError = vi.fn<(error: unknown) => void>();
  let wall = 1000;
  let performanceTime = 0;
  const profiler = new RollingCpuProfiler({
    debugger: cdp,
    now: (): number => {
      wall += 10;
      return wall;
    },
    onError,
    onSegment: (segment): void => {
      segments.push(segment);
    },
    performanceNow: (): number => {
      performanceTime += 3;
      return performanceTime;
    },
    samplingIntervalInMicroseconds: 5000,
    segmentDurationInMilliseconds: 10_000
  });
  return { cdp, onError, profiler, segments };
}

function getMethods(cdp: MockDebugger): string[] {
  return cdp.sendCommand.mock.calls.map(([method]) => method);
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
    expect(getMethods(cdp)).toEqual(['Profiler.enable', 'Profiler.setSamplingInterval', 'Profiler.start']);
    expect(cdp.sendCommand).toHaveBeenCalledWith('Profiler.setSamplingInterval', { interval: 5000 });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(getMethods(cdp).slice(3)).toEqual(['Profiler.stop', 'Profiler.setSamplingInterval', 'Profiler.start']);
    expect(segments).toEqual([{ profile: { endTime: 1, nodes: [], startTime: 0 }, timestamp: 1015, transferInMilliseconds: 3 }]);

    await profiler.stop();
    expect(segments).toHaveLength(2);
    expect(cdp.detach).toHaveBeenCalledOnce();

    await profiler.stop();
    expect(segments).toHaveLength(2);
  });

  it('should not start twice', async () => {
    const { cdp, profiler } = createHarness();

    await profiler.start();
    await profiler.start();
    expect(getMethods(cdp).filter((method) => method === 'Profiler.start')).toHaveLength(1);
    await profiler.stop();
  });

  it('should step aside for a recording made by hand and resume after it', async () => {
    const { cdp, profiler, segments } = createHarness();
    await profiler.start();

    const result = await withExclusiveProfiler(cdp, () => {
      expect(segments).toHaveLength(1);
      expect(getMethods(cdp).at(-1)).toBe('Profiler.stop');
      return Promise.resolve('manual');
    });
    expect(result).toBe('manual');
    await vi.advanceTimersByTimeAsync(0);
    expect(getMethods(cdp).slice(-2)).toEqual(['Profiler.setSamplingInterval', 'Profiler.start']);

    await profiler.stop();
    // Unregistered on stop: a later recording made by hand pauses nothing.
    const callCount = cdp.sendCommand.mock.calls.length;
    await withExclusiveProfiler(cdp, () => noopAsync());
    expect(cdp.sendCommand.mock.calls).toHaveLength(callCount);
  });

  it('should stay paused while a recording made by hand runs, and resume nothing once stopped', async () => {
    const { cdp, profiler } = createHarness();
    await profiler.start();
    await withExclusiveProfiler(cdp, async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(getMethods(cdp).filter((method) => method === 'Profiler.start')).toHaveLength(1);
      await profiler.stop();
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(getMethods(cdp).filter((method) => method === 'Profiler.start')).toHaveLength(1);
  });

  it('should not start the next segment when stopped while a rotation is queued', async () => {
    const { cdp, profiler } = createHarness();
    await profiler.start();
    vi.advanceTimersToNextTimer();
    await profiler.stop();
    expect(getMethods(cdp).filter((method) => method === 'Profiler.start')).toHaveLength(1);
  });

  it('should read the clocks by default', async () => {
    const cdp = createDebugger();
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
    expect(segments[0]?.transferInMilliseconds).toBeGreaterThanOrEqual(0);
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
