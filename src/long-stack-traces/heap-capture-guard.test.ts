import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { HeapUsage } from './heap-capture-guard.ts';

import {
  formatHeapCaptureGuardChange,
  HEAP_CHECK_INTERVAL_IN_MILLISECONDS,
  HeapCaptureGuard,
  RESUME_MARGIN_IN_PERCENT
} from './heap-capture-guard.ts';

interface GuardHarness {
  readonly changes: HeapCaptureGuardChange[];
  readonly guard: HeapCaptureGuard;
  readonly readHeapUsage: ReturnType<typeof vi.fn<() => HeapUsage>>;
  readonly setTime: (time: number) => void;
  readonly setUsedInPercent: (usedInPercent: number) => void;
}

type HeapCaptureGuardChange = Parameters<typeof formatHeapCaptureGuardChange>[0];

const HEAP_SIZE_LIMIT = 1000;
const THRESHOLD_IN_PERCENT = 70;

function createGuard(heapSizeLimit = HEAP_SIZE_LIMIT): GuardHarness {
  let time = 0;
  let usedHeapSize = 0;
  const changes: HeapCaptureGuardChange[] = [];
  const readHeapUsage = vi.fn((): HeapUsage => ({ heapSizeLimitInBytes: heapSizeLimit, usedHeapSizeInBytes: usedHeapSize }));
  const guard = new HeapCaptureGuard({
    getThresholdInPercent: (): number => THRESHOLD_IN_PERCENT,
    getTime: (): number => time,
    onChange: (change): void => {
      changes.push(change);
    },
    readHeapUsage
  });
  return {
    changes,
    guard,
    readHeapUsage,
    setTime(value: number): void {
      time = value;
    },
    setUsedInPercent(usedInPercent: number): void {
      usedHeapSize = HEAP_SIZE_LIMIT * usedInPercent / 100;
    }
  };
}

describe('HeapCaptureGuard', () => {
  it('should not suspend while the heap is below the threshold', () => {
    const harness = createGuard();
    harness.setUsedInPercent(THRESHOLD_IN_PERCENT - 1);

    expect(harness.guard.isSuspended()).toBe(false);
    expect(harness.changes).toEqual([]);
  });

  it('should suspend once the heap reaches the threshold, and report it once', () => {
    const harness = createGuard();
    harness.setUsedInPercent(THRESHOLD_IN_PERCENT);

    expect(harness.guard.isSuspended()).toBe(true);
    harness.setTime(HEAP_CHECK_INTERVAL_IN_MILLISECONDS);
    expect(harness.guard.isSuspended()).toBe(true);

    expect(harness.changes).toEqual([{ isSuspended: true, thresholdInPercent: THRESHOLD_IN_PERCENT, usedInPercent: THRESHOLD_IN_PERCENT }]);
  });

  it('should read the heap at most once per interval', () => {
    const harness = createGuard();
    harness.guard.isSuspended();
    harness.setUsedInPercent(THRESHOLD_IN_PERCENT + 10);
    harness.setTime(HEAP_CHECK_INTERVAL_IN_MILLISECONDS - 1);

    expect(harness.guard.isSuspended()).toBe(false);
    expect(harness.readHeapUsage).toHaveBeenCalledOnce();

    harness.setTime(HEAP_CHECK_INTERVAL_IN_MILLISECONDS);
    expect(harness.guard.isSuspended()).toBe(true);
    expect(harness.readHeapUsage).toHaveBeenCalledTimes(2);
  });

  it('should resume only once the heap falls below the threshold minus the margin', () => {
    const harness = createGuard();
    harness.setUsedInPercent(THRESHOLD_IN_PERCENT);
    harness.guard.isSuspended();

    harness.setUsedInPercent(THRESHOLD_IN_PERCENT - RESUME_MARGIN_IN_PERCENT);
    harness.setTime(HEAP_CHECK_INTERVAL_IN_MILLISECONDS);
    expect(harness.guard.isSuspended()).toBe(true);

    harness.setUsedInPercent(THRESHOLD_IN_PERCENT - RESUME_MARGIN_IN_PERCENT - 1);
    harness.setTime(2 * HEAP_CHECK_INTERVAL_IN_MILLISECONDS);
    expect(harness.guard.isSuspended()).toBe(false);

    expect(harness.changes.map((change) => change.isSuspended)).toEqual([true, false]);
  });

  it('should keep its state when the heap limit is not reported', () => {
    const harness = createGuard(0);

    expect(harness.guard.isSuspended()).toBe(false);
    expect(harness.changes).toEqual([]);
  });
});

describe('formatHeapCaptureGuardChange', () => {
  it('should say when capturing pauses and when it resumes', () => {
    expect(formatHeapCaptureGuardChange({ isSuspended: true, thresholdInPercent: 70, usedInPercent: 72.4 })).toBe(
      'long stack traces paused: the heap is at 72% of its limit, at or over the 70% warning threshold; callbacks scheduled from now on get no long stack trace until it falls below 65%'
    );
    expect(formatHeapCaptureGuardChange({ isSuspended: false, thresholdInPercent: 70, usedInPercent: 60 })).toBe(
      'long stack traces resumed: the heap is at 60% of its limit'
    );
  });
});
