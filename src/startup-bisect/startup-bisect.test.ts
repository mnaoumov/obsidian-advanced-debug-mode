import {
  describe,
  expect,
  it
} from 'vitest';

import type {
  StartupBisectResult,
  StartupBisectState
} from './startup-bisect.ts';

import {
  getPluginLoadTimeRange,
  getRemainingRoundCount,
  getRoundEnabledPluginIds,
  getStartupTimeRanges,
  parseStartupBisectResult,
  parseStartupBisectState,
  recordStartupBisectRound,
  startStartupBisect,
  StartupBisectOutcome
} from './startup-bisect.ts';

type StartupBisectStep = ReturnType<typeof recordStartupBisectRound>;

const THRESHOLD = 2000;
const SLOW = 3000;
const FAST = 1000;

function expectContinue(step: StartupBisectStep): StartupBisectState {
  if (step.kind !== 'continue') {
    throw new Error('Expected the bisect to continue');
  }
  return step.state;
}

function expectDone(step: StartupBisectStep): StartupBisectResult {
  if (step.kind !== 'done') {
    throw new Error('Expected the bisect to finish');
  }
  return step.result;
}

function record(state: StartupBisectState, startupTimeInMilliseconds: number, pluginLoadTimesInMilliseconds: Record<string, number> = {}): StartupBisectStep {
  return recordStartupBisectRound(state, { pluginLoadTimesInMilliseconds, startupTimeInMilliseconds, timestamp: 2 });
}

// Simulates startups that are slow exactly while `culprit` is enabled.
function runWithCulprit(suspectPluginIds: string[], culprit: null | string, baseline: null | number = SLOW): StartupBisectResult {
  let state = start(suspectPluginIds, baseline);
  for (let index = 0; index < 10; index++) {
    const isCulpritEnabled = culprit !== null && getRoundEnabledPluginIds(state).includes(culprit);
    const step = record(state, isCulpritEnabled ? SLOW : FAST);
    if (step.kind === 'done') {
      return step.result;
    }
    state = step.state;
  }
  throw new Error('The bisect did not finish');
}

function start(suspectPluginIds: string[], baselineInMilliseconds: null | number = SLOW): StartupBisectState {
  return startStartupBisect({
    baselineInMilliseconds,
    originalEnabledPluginIds: ['own', ...suspectPluginIds, 'kept'],
    suspectPluginIds,
    thresholdInMilliseconds: THRESHOLD,
    timestamp: 1
  });
}

describe('startStartupBisect', () => {
  it('should disable the second half of the suspects first', () => {
    const state = start(['a', 'b', 'c', 'd', 'e']);

    expect(state.pendingDisabledPluginIds).toEqual(['d', 'e']);
    expect(getRoundEnabledPluginIds(state)).toEqual(['own', 'a', 'b', 'c', 'kept']);
  });

  it('should disable a single suspect on its own', () => {
    expect(start(['a']).pendingDisabledPluginIds).toEqual(['a']);
  });

  it('should refuse a bisect without suspects', () => {
    expect(() => start([])).toThrow('at least one suspect');
  });
});

describe('recordStartupBisectRound', () => {
  it.each(['a', 'b', 'c', 'd', 'e', 'f', 'g'])('should find the culprit %s among seven suspects', (culprit) => {
    const result = runWithCulprit(['a', 'b', 'c', 'd', 'e', 'f', 'g'], culprit);

    expect(result.outcome).toBe(StartupBisectOutcome.Culprit);
    expect(result.candidatePluginId).toBe(culprit);
    expect(result.rounds.length).toBeLessThanOrEqual(getRemainingRoundCount(7));
  });

  it('should keep the disabled half after a fast startup', () => {
    const state = expectContinue(record(start(['a', 'b', 'c', 'd']), FAST));

    expect(state.suspectPluginIds).toEqual(['c', 'd']);
    expect(state.pendingDisabledPluginIds).toEqual(['d']);
  });

  it('should keep the enabled half after a slow startup', () => {
    const state = expectContinue(record(start(['a', 'b', 'c', 'd']), SLOW));

    expect(state.suspectPluginIds).toEqual(['a', 'b']);
    expect(state.rounds).toHaveLength(1);
  });

  it('should finish after a fast startup that disabled one suspect alone', () => {
    const result = expectDone(record(start(['a', 'b']), FAST));

    expect(result.candidatePluginId).toBe('b');
    expect(result.outcome).toBe(StartupBisectOutcome.Culprit);
    expect(result.finishTimestamp).toBe(2);
  });

  it('should confirm the last suspect left by a slow startup', () => {
    const state = expectContinue(record(start(['a', 'b']), SLOW));

    expect(state.suspectPluginIds).toEqual(['a']);
    expect(state.pendingDisabledPluginIds).toEqual(['a']);
    expect(expectDone(record(state, FAST)).outcome).toBe(StartupBisectOutcome.Culprit);
  });

  it('should report a startup that stays slow without the last suspect', () => {
    const result = runWithCulprit(['a', 'b', 'c'], 'kept');

    expect(result.outcome).toBe(StartupBisectOutcome.StillSlowWithoutIt);
    expect(result.candidatePluginId).toBe('a');
  });

  it('should report a slowness that never came back', () => {
    expect(runWithCulprit(['a', 'b', 'c'], null, FAST).outcome).toBe(StartupBisectOutcome.NeverSlow);
    expect(runWithCulprit(['a', 'b', 'c'], null, null).outcome).toBe(StartupBisectOutcome.NeverSlow);
  });

  it('should find the culprit without a baseline', () => {
    expect(runWithCulprit(['a', 'b', 'c'], 'b', null).outcome).toBe(StartupBisectOutcome.Culprit);
  });

  it('should count a slow baseline as a slow startup with the suspect', () => {
    expect(runWithCulprit(['a', 'b', 'c'], null, SLOW).outcome).toBe(StartupBisectOutcome.Culprit);
  });
});

describe('getRemainingRoundCount', () => {
  it('should count the halving rounds and the confirmation', () => {
    expect(getRemainingRoundCount(0)).toBe(1);
    expect(getRemainingRoundCount(1)).toBe(1);
    expect(getRemainingRoundCount(2)).toBe(2);
    expect(getRemainingRoundCount(8)).toBe(4);
    expect(getRemainingRoundCount(9)).toBe(5);
  });
});

describe('getStartupTimeRanges and getPluginLoadTimeRange', () => {
  it('should split the startups by whether the plugin was enabled', () => {
    const first = expectContinue(record(start(['a', 'b']), SLOW, { a: 900 }));
    const result = expectDone(record(first, FAST, { b: 50 }));

    expect(getStartupTimeRanges(result, 'a')).toEqual({
      withIt: { count: 2, maxInMilliseconds: SLOW, minInMilliseconds: SLOW },
      withoutIt: { count: 1, maxInMilliseconds: FAST, minInMilliseconds: FAST }
    });
    expect(getPluginLoadTimeRange(result, 'a')).toEqual({ count: 1, maxInMilliseconds: 900, minInMilliseconds: 900 });
    expect(getPluginLoadTimeRange(result, 'c')).toBeNull();
  });

  it('should leave out an unknown baseline', () => {
    const result = expectDone(record(start(['a'], null), FAST));

    expect(getStartupTimeRanges(result, 'a')).toEqual({ withIt: null, withoutIt: { count: 1, maxInMilliseconds: FAST, minInMilliseconds: FAST } });
  });
});

describe('parseStartupBisectState and parseStartupBisectResult', () => {
  it('should read back what was persisted', () => {
    const state = start(['a', 'b']);
    const result = expectDone(record(start(['a']), FAST));

    expect(parseStartupBisectState(structuredClone(state))).toEqual(state);
    expect(parseStartupBisectResult(structuredClone(result))).toEqual(result);
  });

  it('should refuse anything else', () => {
    expect(parseStartupBisectState(null)).toBeNull();
    expect(parseStartupBisectState({ ...start(['a']), suspectPluginIds: [1] })).toBeNull();
    expect(parseStartupBisectState({ ...start(['a']), baselineInMilliseconds: 'x' })).toBeNull();
    expect(parseStartupBisectResult('x')).toBeNull();
    expect(parseStartupBisectResult({ candidatePluginId: 'a', originalEnabledPluginIds: [], outcome: 'other', rounds: [], thresholdInMilliseconds: 1 })).toBeNull();
  });
});
