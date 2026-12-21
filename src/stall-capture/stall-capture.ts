// The renderer's half of the stall capture: the constants it shares with the main-process watchdog, and the setting's rule.

/**
 * The IPC channel of the renderer's heartbeat, read by the watchdog as `webContents` `ipc-message`.
 */
export const STALL_HEARTBEAT_CHANNEL = 'advanced-debug-mode:stall-heartbeat';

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
