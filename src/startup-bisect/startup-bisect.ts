export enum StartupBisectOutcome {
  // Slow with the suspect, fast with only the suspect disabled.
  Culprit = 'culprit',
  // No startup with the suspect enabled was slow, so its startups say nothing about it.
  NeverSlow = 'neverSlow',
  // The startup with only the suspect disabled was slow as well, so the slowness is not the suspect's.
  StillSlowWithoutIt = 'stillSlowWithoutIt'
}

export interface StartupBisectResult {
  readonly baselineInMilliseconds: null | number;
  // The last suspect left, which is the culprit only when the outcome says so.
  readonly candidatePluginId: string;
  readonly finishTimestamp: number;
  readonly originalEnabledPluginIds: readonly string[];
  readonly outcome: StartupBisectOutcome;
  readonly rounds: readonly StartupBisectRound[];
  readonly startTimestamp: number;
  readonly thresholdInMilliseconds: number;
}

/**
 * One measured startup of a bisect.
 */
export interface StartupBisectRound {
  // The suspects this round disabled; every other plugin of the original set was enabled.
  readonly disabledPluginIds: readonly string[];
  readonly isSlow: boolean;
  // Each enabled suspect's own load time, for the suspects whose load was measured.
  readonly pluginLoadTimesInMilliseconds: Readonly<Record<string, number>>;
  readonly startupTimeInMilliseconds: number;
  readonly timestamp: number;
}

/**
 * What a bisect keeps across the restarts.
 */
export interface StartupBisectState {
  // The time to layout ready of the startup the bisect was started from, with every plugin enabled; `null` when unknown.
  readonly baselineInMilliseconds: null | number;
  readonly originalEnabledPluginIds: readonly string[];
  // The suspects the next startup disables.
  readonly pendingDisabledPluginIds: readonly string[];
  readonly rounds: readonly StartupBisectRound[];
  readonly startTimestamp: number;
  // The plugins that may still be the culprit.
  readonly suspectPluginIds: readonly string[];
  readonly thresholdInMilliseconds: number;
}

/**
 * The time range of a set of startups.
 */
export interface StartupTimeRange {
  readonly count: number;
  readonly maxInMilliseconds: number;
  readonly minInMilliseconds: number;
}

interface BuildResultParams {
  readonly candidatePluginId: string;
  readonly confirmationRound: StartupBisectRound;
  readonly rounds: readonly StartupBisectRound[];
  readonly state: StartupBisectState;
  readonly timestamp: number;
}

interface RecordStartupBisectRoundOptions {
  readonly pluginLoadTimesInMilliseconds: Readonly<Record<string, number>>;
  readonly startupTimeInMilliseconds: number;
  readonly timestamp: number;
}

interface StartStartupBisectParams {
  readonly baselineInMilliseconds: null | number;
  readonly originalEnabledPluginIds: readonly string[];
  readonly suspectPluginIds: readonly string[];
  readonly thresholdInMilliseconds: number;
  readonly timestamp: number;
}

interface StartupBisectContinueStep {
  readonly kind: 'continue';
  readonly state: StartupBisectState;
}

interface StartupBisectDoneStep {
  readonly kind: 'done';
  readonly result: StartupBisectResult;
}

type StartupBisectStep = StartupBisectContinueStep | StartupBisectDoneStep;

interface StartupTimeRanges {
  readonly withIt: null | StartupTimeRange;
  readonly withoutIt: null | StartupTimeRange;
}

/**
 * A plugin's own load times over the bisect startups that measured it.
 *
 * @param result - The bisect result.
 * @param pluginId - The plugin.
 * @returns The range, or `null` when its load was never measured.
 */
export function getPluginLoadTimeRange(result: StartupBisectResult, pluginId: string): null | StartupTimeRange {
  const loadTimes: number[] = [];
  for (const round of result.rounds) {
    const loadTime = round.pluginLoadTimesInMilliseconds[pluginId];
    if (loadTime !== undefined) {
      loadTimes.push(loadTime);
    }
  }
  return getRange(loadTimes);
}

/**
 * How many more startups the bisect needs at most, the confirmation included.
 *
 * @param suspectCount - The suspects left.
 * @returns The startups.
 */
export function getRemainingRoundCount(suspectCount: number): number {
  return Math.ceil(Math.log2(Math.max(suspectCount, 1))) + 1;
}

/**
 * The plugins the next startup of the bisect enables: the original set, in its order, without the suspects it disables.
 *
 * @param state - The bisect state.
 * @returns The plugin ids.
 */
export function getRoundEnabledPluginIds(state: StartupBisectState): string[] {
  const disabled = new Set(state.pendingDisabledPluginIds);
  return state.originalEnabledPluginIds.filter((pluginId) => !disabled.has(pluginId));
}

/**
 * The startup times with a plugin enabled, the baseline included, and with it disabled.
 *
 * @param result - The bisect result.
 * @param pluginId - The plugin.
 * @returns The two ranges; `null` where there was no such startup.
 */
export function getStartupTimeRanges(result: StartupBisectResult, pluginId: string): StartupTimeRanges {
  const withIt: number[] = result.baselineInMilliseconds === null ? [] : [result.baselineInMilliseconds];
  const withoutIt: number[] = [];
  for (const round of result.rounds) {
    (round.disabledPluginIds.includes(pluginId) ? withoutIt : withIt).push(round.startupTimeInMilliseconds);
  }
  return { withIt: getRange(withIt), withoutIt: getRange(withoutIt) };
}

/**
 * Reads a persisted result back, or `null` when it is missing or not a result.
 *
 * @param value - What local storage returned.
 * @returns The result.
 */
export function parseStartupBisectResult(value: unknown): null | StartupBisectResult {
  if (!isRecord(value)) {
    return null;
  }

  return isStartupBisectResult(value) ? value : null;
}

/**
 * Reads a persisted state back, or `null` when it is missing or not a state.
 *
 * @param value - What local storage returned.
 * @returns The state.
 */
export function parseStartupBisectState(value: unknown): null | StartupBisectState {
  if (!isRecord(value)) {
    return null;
  }

  return isStartupBisectState(value) ? value : null;
}

/**
 * Takes in the measured startup and decides the next one.
 *
 * A slow startup clears the suspects it disabled, because the startup was slow without them; a fast one keeps only
 * those, because disabling them made it fast. The last suspect left is confirmed by a startup that disables only it.
 *
 * @param state - The bisect state the startup ran with.
 * @param params - The measured startup.
 * @returns The next state, or the result.
 */
export function recordStartupBisectRound(state: StartupBisectState, params: RecordStartupBisectRoundOptions): StartupBisectStep {
  const round: StartupBisectRound = {
    disabledPluginIds: state.pendingDisabledPluginIds,
    isSlow: params.startupTimeInMilliseconds >= state.thresholdInMilliseconds,
    pluginLoadTimesInMilliseconds: params.pluginLoadTimesInMilliseconds,
    startupTimeInMilliseconds: params.startupTimeInMilliseconds,
    timestamp: params.timestamp
  };
  const rounds = [...state.rounds, round];
  const [lastSuspectPluginId] = state.suspectPluginIds;
  // One suspect left means this was its confirmation round.
  if (state.suspectPluginIds.length === 1 && lastSuspectPluginId !== undefined) {
    return { kind: 'done', result: buildResult({ candidatePluginId: lastSuspectPluginId, confirmationRound: round, rounds, state, timestamp: params.timestamp }) };
  }

  const disabled = new Set(round.disabledPluginIds);
  // A slow round clears what it disabled; a fast one keeps only that.
  const suspectPluginIds = state.suspectPluginIds.filter((pluginId) => disabled.has(pluginId) !== round.isSlow);

  // A fast round that disabled one suspect alone was that suspect's confirmation round already.
  const [candidatePluginId] = suspectPluginIds;
  if (!round.isSlow && round.disabledPluginIds.length === 1 && candidatePluginId !== undefined) {
    return { kind: 'done', result: buildResult({ candidatePluginId, confirmationRound: round, rounds, state, timestamp: params.timestamp }) };
  }

  return {
    kind: 'continue',
    state: {
      ...state,
      pendingDisabledPluginIds: getHalfToDisable(suspectPluginIds),
      rounds,
      suspectPluginIds
    }
  };
}

/**
 * Starts a bisect: the first startup disables the second half of the suspects.
 *
 * @param params - The plugin set, the suspects, the threshold and the baseline.
 * @returns The state to persist.
 */
export function startStartupBisect(params: StartStartupBisectParams): StartupBisectState {
  if (params.suspectPluginIds.length === 0) {
    throw new Error('A startup bisect needs at least one suspect.');
  }

  return {
    baselineInMilliseconds: params.baselineInMilliseconds,
    originalEnabledPluginIds: [...params.originalEnabledPluginIds],
    pendingDisabledPluginIds: getHalfToDisable(params.suspectPluginIds),
    rounds: [],
    startTimestamp: params.timestamp,
    suspectPluginIds: [...params.suspectPluginIds],
    thresholdInMilliseconds: params.thresholdInMilliseconds
  };
}

function buildResult(params: BuildResultParams): StartupBisectResult {
  const { candidatePluginId, confirmationRound, rounds, state } = params;
  const wasSlowWithIt = (state.baselineInMilliseconds !== null && state.baselineInMilliseconds >= state.thresholdInMilliseconds)
    || rounds.some((round) => round.isSlow && !round.disabledPluginIds.includes(candidatePluginId));
  let outcome: StartupBisectOutcome;
  if (confirmationRound.isSlow) {
    outcome = StartupBisectOutcome.StillSlowWithoutIt;
  } else if (wasSlowWithIt) {
    outcome = StartupBisectOutcome.Culprit;
  } else {
    outcome = StartupBisectOutcome.NeverSlow;
  }

  return {
    baselineInMilliseconds: state.baselineInMilliseconds,
    candidatePluginId,
    finishTimestamp: params.timestamp,
    originalEnabledPluginIds: state.originalEnabledPluginIds,
    outcome,
    rounds,
    startTimestamp: state.startTimestamp,
    thresholdInMilliseconds: state.thresholdInMilliseconds
  };
}

function isStartupBisectResult(value: Record<string, unknown>): value is Record<string, unknown> & StartupBisectResult {
  return typeof value['candidatePluginId'] === 'string'
    && Object.values(StartupBisectOutcome).includes(value['outcome'])
    && isStringArray(value['originalEnabledPluginIds'])
    && Array.isArray(value['rounds'])
    && typeof value['thresholdInMilliseconds'] === 'number';
}

function isStartupBisectState(value: Record<string, unknown>): value is Record<string, unknown> & StartupBisectState {
  return isStringArray(value['originalEnabledPluginIds'])
    && isStringArray(value['pendingDisabledPluginIds'])
    && isStringArray(value['suspectPluginIds'])
    && Array.isArray(value['rounds'])
    && typeof value['thresholdInMilliseconds'] === 'number'
    && typeof value['startTimestamp'] === 'number'
    && (value['baselineInMilliseconds'] === null || typeof value['baselineInMilliseconds'] === 'number');
}

const HALVES = 2;

// One suspect is disabled on its own, which is the confirmation round; of more, the second half.
function getHalfToDisable(suspectPluginIds: readonly string[]): string[] {
  return suspectPluginIds.length === 1 ? [...suspectPluginIds] : suspectPluginIds.slice(Math.ceil(suspectPluginIds.length / HALVES));
}

function getRange(values: readonly number[]): null | StartupTimeRange {
  return values.length === 0 ? null : { count: values.length, maxInMilliseconds: Math.max(...values), minInMilliseconds: Math.min(...values) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
