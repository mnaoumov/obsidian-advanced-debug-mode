// The renderer's half of the stall capture: the constants it shares with the main-process watchdog, and the setting's rule.

/**
 * The IPC channel of the renderer's heartbeat, read by the watchdog as `webContents` `ipc-message`.
 */
export const STALL_HEARTBEAT_CHANNEL = 'advanced-debug-mode:stall-heartbeat';

/**
 * The health file's name in the diagnostics folder: what a watchdog outside Obsidian reads. The demo vault documents it, so
 * its name and its fields are a contract.
 */
export const HEALTH_FILE_NAME = 'health.json';

/**
 * How often the renderer sends its heartbeat.
 */
export const STALL_HEARTBEAT_INTERVAL_IN_MILLISECONDS = 1000;

/**
 * How long `Debugger.pause` may take before the watchdog writes the capture without a stack. V8 serves it by interrupt,
 * in a few milliseconds even while a busy loop runs (measured: 2 ms).
 */
export const STALL_PAUSE_TIMEOUT_IN_MILLISECONDS = 5000;

/**
 * The shortest stall threshold: a few heartbeats, so a long garbage collection or a slow layout is not called a stall.
 */
export const MIN_STALL_THRESHOLD_IN_SECONDS = 5;

const PERCENT = 100;

/**
 * The heap as the renderer saw it at a heartbeat, in the memory trail's field names.
 */
export interface StallHeapSample {
  readonly heapLimitBytes: number;
  readonly time: string;
  readonly totalHeapBytes: number;
  readonly usedHeapBytes: number;
  readonly usedPercent: number;
}

/**
 * The part of `v8.getHeapStatistics()` a heartbeat carries.
 */
export type StallHeapStatistics = Pick<import('node:v8').HeapInfo, 'heap_size_limit' | 'total_heap_size' | 'used_heap_size'>;

/**
 * Builds the heap sample sent with a heartbeat.
 *
 * @param statistics - The heap statistics.
 * @param timestamp - When they were read.
 * @returns The sample.
 */
export function createStallHeapSample(statistics: StallHeapStatistics, timestamp: number): StallHeapSample {
  return {
    heapLimitBytes: statistics.heap_size_limit,
    time: new Date(timestamp).toISOString(),
    totalHeapBytes: statistics.total_heap_size,
    usedHeapBytes: statistics.used_heap_size,
    usedPercent: Number((statistics.used_heap_size / statistics.heap_size_limit * PERCENT).toFixed(1))
  };
}

/**
 * Whether a value is a valid `stallThresholdInSeconds`: a whole number of seconds, at least
 * {@link MIN_STALL_THRESHOLD_IN_SECONDS}.
 *
 * @param value - The value.
 * @returns Whether it is valid.
 */
export function isValidStallThreshold(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_STALL_THRESHOLD_IN_SECONDS;
}
