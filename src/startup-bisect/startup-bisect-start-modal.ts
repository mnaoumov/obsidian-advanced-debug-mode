import type { App } from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { Modal } from 'obsidian';

import type { StartupBisectComponent } from './startup-bisect-component.ts';

import { formatMilliseconds } from '../plugin-load-times/plugin-load-times.ts';
import { getRemainingRoundCount } from './startup-bisect.ts';

interface StartupBisectStartModalConstructorParams {
  readonly app: App;
  readonly startupBisectComponent: StartupBisectComponent;
}

// The default threshold is this share of the current startup, rounded to this step.
const DEFAULT_THRESHOLD_SHARE = 0.75;
const THRESHOLD_STEP_IN_MILLISECONDS = 100;
const FALLBACK_THRESHOLD_IN_MILLISECONDS = 3000;

export class StartupBisectStartModal extends Modal {
  private readonly startupBisectComponent: StartupBisectComponent;

  public constructor(params: StartupBisectStartModalConstructorParams) {
    super(params.app);
    this.startupBisectComponent = params.startupBisectComponent;
  }

  public override onOpen(): void {
    this.setTitle('Start startup bisect');
    this.modalEl.addClass('advanced-debug-mode-startup-bisect');
    const { contentEl } = this;
    contentEl.empty();

    const suspectPluginIds = this.startupBisectComponent.getSuspectCandidatePluginIds();
    if (suspectPluginIds.length === 0) {
      contentEl.createEl('p', { text: 'No other plugin is enabled, so there is nothing to bisect.' });
      return;
    }

    contentEl.createEl('p', {
      text: 'Each restart disables part of the checked plugins, measures the time to layout ready, and keeps the part that explains a slow startup. The app reloads by itself between the startups. When the bisect finishes or is cancelled, the plugins enabled now are enabled again, in their order.'
    });

    const baselineInMilliseconds = this.startupBisectComponent.getBaselineInMilliseconds();
    contentEl.createEl('p', {
      text: baselineInMilliseconds === null
        ? 'The time to layout ready of this startup is not known, because this plugin was enabled after it.'
        : `This startup reached layout ready after ${formatMilliseconds(baselineInMilliseconds)}, plugin load delays left out.`
    });

    const thresholdLabel = contentEl.createEl('label', { text: 'A startup is slow from (ms): ' });
    const thresholdInput = thresholdLabel.createEl('input', {
      attr: { min: '1', step: String(THRESHOLD_STEP_IN_MILLISECONDS) },
      type: 'number',
      value: String(getDefaultThreshold(baselineInMilliseconds))
    });

    contentEl.createEl('p', { text: 'Suspects:' });
    const list = contentEl.createDiv({ cls: 'advanced-debug-mode-startup-bisect-suspects' });
    const checkboxes = new Map<string, HTMLInputElement>();
    for (const pluginId of suspectPluginIds) {
      const label = list.createEl('label');
      const checkbox = label.createEl('input', { type: 'checkbox' });
      checkbox.checked = true;
      label.appendText(' ');
      appendCodeBlock(label, this.startupBisectComponent.getPluginName(pluginId));
      list.createEl('br');
      checkboxes.set(pluginId, checkbox);
    }

    const summary = contentEl.createEl('p');
    const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
    const startButton = buttons.createEl('button', { cls: 'mod-cta', text: 'Start' });
    buttons.createEl('button', { text: 'Cancel' }, (button) => {
      button.addEventListener('click', () => {
        this.close();
      });
    });

    function getChecked(): string[] {
      return suspectPluginIds.filter((pluginId) => checkboxes.get(pluginId)?.checked === true);
    }
    function getThreshold(): number {
      return Number(thresholdInput.value);
    }
    function update(): void {
      const checkedCount = getChecked().length;
      const threshold = getThreshold();
      const isValid = checkedCount > 0 && Number.isFinite(threshold) && threshold > 0;
      startButton.disabled = !isValid;
      summary.setText(
        isValid
          ? `${String(checkedCount)} suspects: at most ${String(getRemainingRoundCount(checkedCount))} restarts.`
          : 'Check at least one suspect and enter a threshold above 0.'
      );
    }
    thresholdInput.addEventListener('input', update);
    for (const checkbox of checkboxes.values()) {
      checkbox.addEventListener('change', update);
    }
    startButton.addEventListener('click', () => {
      const suspectsToBisect = getChecked();
      const thresholdInMilliseconds = getThreshold();
      this.close();
      invokeAsyncSafely(() => this.startupBisectComponent.start({ suspectPluginIds: suspectsToBisect, thresholdInMilliseconds }));
    });
    update();
  }
}

function getDefaultThreshold(baselineInMilliseconds: null | number): number {
  return baselineInMilliseconds === null ? FALLBACK_THRESHOLD_IN_MILLISECONDS : Math.max(THRESHOLD_STEP_IN_MILLISECONDS, Math.round(baselineInMilliseconds * DEFAULT_THRESHOLD_SHARE / THRESHOLD_STEP_IN_MILLISECONDS) * THRESHOLD_STEP_IN_MILLISECONDS);
}
