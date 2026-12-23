import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { waitForAllAsyncOperations } from '@mnaoumov/typescript-test-toolkit/async-operation-tracking';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { StartupBisectComponent } from './startup-bisect-component.ts';

import { StartupBisectStartModal } from './startup-bisect-start-modal.ts';

interface OpenedStartModal {
  readonly modal: StartupBisectStartModal;
  readonly start: ReturnType<typeof vi.fn>;
}

interface StartModalOptions {
  readonly baselineInMilliseconds?: null | number;
  readonly suspectPluginIds?: string[];
}

function getButton(modal: StartupBisectStartModal, text: string): HTMLButtonElement {
  const button = [...modal.contentEl.querySelectorAll('button')].find((b) => b.textContent === text);
  if (!button) {
    throw new Error(`No ${text} button`);
  }
  return button;
}

function getThresholdInput(modal: StartupBisectStartModal): HTMLInputElement {
  const input = modal.contentEl.querySelector('input[type="number"]');
  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError('No threshold input');
  }
  return input;
}

function openStartModal(options: StartModalOptions = {}): OpenedStartModal {
  const start = vi.fn(() => noopAsync());
  const modal = new StartupBisectStartModal({
    app: new App(),
    startupBisectComponent: castTo<StartupBisectComponent>({
      getBaselineInMilliseconds: () => options.baselineInMilliseconds === undefined ? 4321 : options.baselineInMilliseconds,
      getPluginName: (pluginId: string) => `Name of ${pluginId}`,
      getSuspectCandidatePluginIds: () => options.suspectPluginIds ?? ['alpha', 'beta', 'gamma'],
      start
    })
  });
  modal.onOpen();
  return { modal, start };
}

describe('StartupBisectStartModal', () => {
  it('should start with the checked suspects and the threshold', async () => {
    const { modal, start } = openStartModal();
    const input = getThresholdInput(modal);

    expect(modal.contentEl.textContent).toContain('This startup reached layout ready after');
    expect(input.value).toBe('3200');
    expect(modal.contentEl.textContent).toContain('3 suspects: at most 3 restarts.');
    expect(modal.contentEl.querySelectorAll(':scope label code')).toHaveLength(3);

    const checkboxes = [...modal.contentEl.querySelectorAll('input[type="checkbox"]')];
    for (const checkbox of checkboxes) {
      if (!(checkbox instanceof HTMLInputElement)) {
        continue;
      }

      checkbox.checked = false;
      checkbox.dispatchEvent(new Event('change'));
    }
    expect(getButton(modal, 'Start').disabled).toBe(true);
    expect(modal.contentEl.textContent).toContain('Check at least one suspect');

    const [first] = checkboxes;
    if (first instanceof HTMLInputElement) {
      first.checked = true;
      first.dispatchEvent(new Event('change'));
    }
    input.value = '2500';
    input.dispatchEvent(new Event('input'));
    getButton(modal, 'Start').click();
    await waitForAllAsyncOperations();

    expect(start).toHaveBeenCalledWith({ suspectPluginIds: ['alpha'], thresholdInMilliseconds: 2500 });
  });

  it('should refuse a threshold of 0 and close on cancel', () => {
    const { modal, start } = openStartModal({ baselineInMilliseconds: null });
    const input = getThresholdInput(modal);

    expect(modal.contentEl.textContent).toContain('is not known');
    expect(input.value).toBe('3000');
    input.value = '0';
    input.dispatchEvent(new Event('input'));
    expect(getButton(modal, 'Start').disabled).toBe(true);

    const close = vi.spyOn(modal, 'close');
    getButton(modal, 'Cancel').click();
    expect(close).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it('should keep a threshold of at least one step for a fast startup', () => {
    const { modal } = openStartModal({ baselineInMilliseconds: 10 });

    expect(getThresholdInput(modal).value).toBe('100');
  });

  it('should say when there is nothing to bisect', () => {
    const { modal } = openStartModal({ suspectPluginIds: [] });

    expect(modal.contentEl.textContent).toBe('No other plugin is enabled, so there is nothing to bisect.');
  });
});
