import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it
} from 'vitest';

import type { StartupBisectComponent } from './startup-bisect-component.ts';
import type { StartupBisectResult } from './startup-bisect.ts';

import { StartupBisectResultModal } from './startup-bisect-result-modal.ts';
import { StartupBisectOutcome } from './startup-bisect.ts';

function openResultModal(result: Partial<StartupBisectResult>): StartupBisectResultModal {
  const modal = new StartupBisectResultModal({
    app: new App(),
    result: {
      baselineInMilliseconds: 3000,
      candidatePluginId: 'gamma',
      finishTimestamp: 2,
      originalEnabledPluginIds: ['alpha', 'beta', 'gamma'],
      outcome: StartupBisectOutcome.Culprit,
      rounds: [
        { disabledPluginIds: ['gamma'], isSlow: false, pluginLoadTimesInMilliseconds: {}, startupTimeInMilliseconds: 900, timestamp: 1 },
        { disabledPluginIds: ['beta'], isSlow: true, pluginLoadTimesInMilliseconds: { gamma: 1500 }, startupTimeInMilliseconds: 2800, timestamp: 1 },
        { disabledPluginIds: ['alpha', 'delta'], isSlow: true, pluginLoadTimesInMilliseconds: { gamma: 1700 }, startupTimeInMilliseconds: 2900, timestamp: 1 }
      ],
      startTimestamp: 1,
      thresholdInMilliseconds: 2000,
      ...result
    },
    startupBisectComponent: castTo<StartupBisectComponent>({ getPluginName: (pluginId: string) => `Name of ${pluginId}` })
  });
  modal.onOpen();
  return modal;
}

describe('StartupBisectResultModal', () => {
  it('should name the culprit with its times', () => {
    const modal = openResultModal({});
    const text = modal.contentEl.textContent;

    expect(text).toContain('The slow startup comes from Name of gamma');
    expect(text).toContain('Time to layout ready with Name of gamma: 2800 ms to 3000 ms over 3 startups; without it: 900 ms.');
    expect(text).toContain('Its own load time: 1500 ms to 1700 ms over 2 startups.');
    const rows = [...modal.contentEl.querySelectorAll(':scope tbody tr')].map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['Before the bisect', 'None', '3000 ms', 'Slow'],
      ['1', 'Name of gamma', '900 ms', 'Fast'],
      ['2', 'Name of beta', '2800 ms', 'Slow'],
      ['3', 'Name of alpha, Name of delta', '2900 ms', 'Slow']
    ]);
    expect([...modal.contentEl.querySelectorAll(':scope td code')].map((codeEl) => codeEl.textContent)).toEqual(['Name of gamma', 'Name of beta', 'Name of alpha', 'Name of delta']);
  });

  it('should explain the outcomes without a culprit', () => {
    expect(openResultModal({ outcome: StartupBisectOutcome.NeverSlow }).contentEl.textContent).toContain('The slowness did not come back');
    const stillSlow = openResultModal({ baselineInMilliseconds: null, outcome: StartupBisectOutcome.StillSlowWithoutIt, rounds: [] });
    expect(stillSlow.contentEl.textContent).toContain('disabled was slow as well');
    expect(stillSlow.contentEl.textContent).toContain('with Name of gamma: no startup; without it: no startup.');
    expect(stillSlow.contentEl.textContent).toContain('Its own load time was not measured');
    expect(stillSlow.contentEl.querySelectorAll(':scope tbody tr')).toHaveLength(0);
  });
});
