import type { App } from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { Modal } from 'obsidian';

import type { FreezeMonitorComponent } from './freeze-monitor-component.ts';
import type { FreezeAttribution } from './freeze-monitor.ts';

import {
  formatFreezeDuration,
  formatFreezeSource,
  FreezeEntryType
} from './freeze-monitor.ts';

interface FreezeHistoryModalConstructorParams {
  readonly app: App;
  readonly freezeMonitorComponent: FreezeMonitorComponent;
}

// The newest freezes are the ones being chased, and a longer table stops being readable.
const SHOWN_RECORD_COUNT = 100;

export class FreezeHistoryModal extends Modal {
  private readonly freezeMonitorComponent: FreezeMonitorComponent;

  public constructor(params: FreezeHistoryModalConstructorParams) {
    super(params.app);
    this.freezeMonitorComponent = params.freezeMonitorComponent;
  }

  public override onOpen(): void {
    this.setTitle('Freeze history');
    this.modalEl.addClass('advanced-debug-mode-freeze-history');
    const { contentEl } = this;
    contentEl.empty();

    const entryTypes = this.freezeMonitorComponent.getObservedEntryTypes();
    const intro = contentEl.createEl('p');
    if (entryTypes.length === 0) {
      intro.appendText('The freeze monitor is not running: it is off in the settings, or this device reports no long frames or tasks (iOS).');
    } else {
      intro.appendText('Observing ');
      if (entryTypes.includes(FreezeEntryType.LongAnimationFrame)) {
        appendCodeBlock(intro, FreezeEntryType.LongAnimationFrame);
        intro.appendText(' entries. Chromium names Obsidian\'s own scripts, but not plugin code, which shows as Not attributed; the activity column gives the last command.');
        if (entryTypes.includes(FreezeEntryType.Heartbeat)) {
          intro.appendText(' A hidden window renders no frames, so there the plugin measures the freezes itself, with a timer. That gives the duration only, up to 50 ms short.');
        }
      } else {
        appendCodeBlock(intro, FreezeEntryType.LongTask);
        intro.appendText(' entries, which give the duration only.');
      }
    }

    const trailFilePath = this.freezeMonitorComponent.getTrailFilePath();
    if (trailFilePath !== null) {
      const trailParagraph = contentEl.createEl('p');
      trailParagraph.appendText('The trail: ');
      appendCodeBlock(trailParagraph, trailFilePath);
    }

    const freezeProfiler = this.freezeMonitorComponent.getFreezeProfiler();
    if (freezeProfiler) {
      contentEl.createEl('button', { text: 'Show which plugins blocked the window' }, (button) => {
        button.addEventListener('click', () => {
          freezeProfiler.openDetails();
        });
      });
    }

    const records = this.freezeMonitorComponent.getHistory();
    if (records.length === 0) {
      contentEl.createEl('p', { text: 'No freezes yet.' });
      return;
    }

    const table = contentEl.createEl('table');
    const headerRow = table.createEl('thead').createEl('tr');
    for (const header of ['Time', 'Duration', 'Blocking', 'Attributed to', 'Activity']) {
      headerRow.createEl('th', { text: header });
    }

    const body = table.createEl('tbody');
    for (const record of records.slice(-SHOWN_RECORD_COUNT).reverse()) {
      const row = body.createEl('tr');
      row.createEl('td', { text: new Date(record.timestamp).toLocaleTimeString() });
      row.createEl('td', { text: formatFreezeDuration(record.durationInMilliseconds) });
      row.createEl('td', { text: formatFreezeDuration(record.blockingDurationInMilliseconds) });
      this.appendAttributions(row.createEl('td'), record.attributions);
      row.createEl('td', { text: record.activity });
    }
  }

  private appendAttributions(cell: HTMLElement, attributions: readonly FreezeAttribution[]): void {
    const getPluginName = (pluginId: string): null | string => this.freezeMonitorComponent.getPluginName(pluginId);
    for (const [index, { durationInMilliseconds, invoker, source }] of attributions.entries()) {
      if (index > 0) {
        cell.appendText('; ');
      }
      if (source.kind === 'plugin') {
        appendCodeBlock(cell, getPluginName(source.pluginId) ?? source.pluginId);
      } else {
        cell.appendText(formatFreezeSource(source, getPluginName));
      }
      cell.appendText(` ${formatFreezeDuration(durationInMilliseconds)}${invoker ? ` (${invoker})` : ''}`);
    }
  }
}
