/**
 * The heap figures the guard reads, from `node:v8`'s `getHeapStatistics()`. The module is loaded by the
 * desktop-guarded facade, so this file never imports a Node.js built-in itself.
 */
export interface HeapUsage {
  readonly heapSizeLimitInBytes: number;
  readonly usedHeapSizeInBytes: number;
}

interface HeapCaptureGuardChange {
  readonly isSuspended: boolean;
  readonly thresholdInPercent: number;
  readonly usedInPercent: number;
}

interface HeapCaptureGuardConstructorParams {
  readonly getThresholdInPercent: (this: void) => number;
  readonly getTime: (this: void) => number;
  readonly onChange: (this: void, change: HeapCaptureGuardChange) => void;
  readonly readHeapUsage: (this: void) => HeapUsage;
}

/**
 * How often the heap is read, at most. The check runs on the hot path of every wrapped callback, and reading the
 * heap statistics allocates, so it is read again only when this much time has passed since the last reading.
 */
export const HEAP_CHECK_INTERVAL_IN_MILLISECONDS = 1000;

/**
 * How far below the threshold the heap must fall before capturing resumes, so a heap that hovers at the threshold
 * does not pause and resume, and write the trail, every second.
 */
export const RESUME_MARGIN_IN_PERCENT = 5;

const PERCENT = 100;

/**
 * Pauses capturing long stack traces while the heap is at or over a threshold. Each capture holds a structured stack
 * trace, so a burst of wrapped callbacks under a full heap is the thing that tips a renderer over.
 */
export class HeapCaptureGuard {
  private readonly getThresholdInPercent: () => number;
  private readonly getTime: () => number;
  private isSuspendedValue = false;
  private lastCheckTime = -Infinity;
  private readonly onChange: (change: HeapCaptureGuardChange) => void;
  private readonly readHeapUsage: () => HeapUsage;

  public constructor(params: HeapCaptureGuardConstructorParams) {
    this.getThresholdInPercent = params.getThresholdInPercent;
    this.getTime = params.getTime;
    this.onChange = params.onChange;
    this.readHeapUsage = params.readHeapUsage;
  }

  public isSuspended(): boolean {
    const time = this.getTime();
    if (time - this.lastCheckTime < HEAP_CHECK_INTERVAL_IN_MILLISECONDS) {
      return this.isSuspendedValue;
    }
    this.lastCheckTime = time;

    const heapUsage = this.readHeapUsage();
    if (!(heapUsage.heapSizeLimitInBytes > 0)) {
      return this.isSuspendedValue;
    }

    const thresholdInPercent = this.getThresholdInPercent();
    const usedInPercent = heapUsage.usedHeapSizeInBytes / heapUsage.heapSizeLimitInBytes * PERCENT;
    const shouldSuspend = usedInPercent >= (this.isSuspendedValue ? thresholdInPercent - RESUME_MARGIN_IN_PERCENT : thresholdInPercent);

    if (shouldSuspend !== this.isSuspendedValue) {
      this.isSuspendedValue = shouldSuspend;
      this.onChange({ isSuspended: shouldSuspend, thresholdInPercent, usedInPercent });
    }

    return this.isSuspendedValue;
  }
}

/**
 * The trail and debug text for a pause or a resume.
 *
 * @param change - What changed.
 * @returns The text.
 */
export function formatHeapCaptureGuardChange(change: HeapCaptureGuardChange): string {
  const used = `${change.usedInPercent.toFixed(0)}%`;
  if (!change.isSuspended) {
    return `long stack traces resumed: the heap is at ${used} of its limit`;
  }

  const threshold = `${String(change.thresholdInPercent)}%`;
  const resumeBelow = `${String(change.thresholdInPercent - RESUME_MARGIN_IN_PERCENT)}%`;
  return `long stack traces paused: the heap is at ${used} of its limit, at or over the ${threshold} warning threshold; `
    + `callbacks scheduled from now on get no long stack trace until it falls below ${resumeBelow}`;
}
