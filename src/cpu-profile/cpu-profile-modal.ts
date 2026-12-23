import type { App } from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { Modal } from 'obsidian';

import type {
  CpuProfileComponent,
  CpuProfileRecording
} from './cpu-profile-component.ts';
import type { CpuProfileRow } from './cpu-profile.ts';

import { formatMilliseconds } from '../plugin-load-times/plugin-load-times.ts';
import { summarizeCpuProfile } from './cpu-profile.ts';

interface CpuProfileModalConstructorParams {
  readonly app: App;
  readonly cpuProfileComponent: CpuProfileComponent;
  readonly recording: CpuProfileRecording;
}

const PERCENT = 100;

export class CpuProfileModal extends Modal {
  private readonly cpuProfileComponent: CpuProfileComponent;
  private readonly recording: CpuProfileRecording;

  public constructor(params: CpuProfileModalConstructorParams) {
    super(params.app);
    this.cpuProfileComponent = params.cpuProfileComponent;
    this.recording = params.recording;
  }

  public override onOpen(): void {
    this.setTitle(this.recording.isStartup ? 'Startup CPU profile' : 'CPU profile');
    this.modalEl.addClass('advanced-debug-mode-cpu-profile');
    const { contentEl } = this;
    contentEl.empty();

    const summary = summarizeCpuProfile(this.recording.profile);
    if (this.recording.isStartup) {
      contentEl.createEl('p', {
        text: 'Recorded from the load of this plugin to layout ready, so the plugins that loaded before this one are not in it. Their load is in the plugin load times.'
      });
    }
    contentEl.createEl('p', {
      text: `Recorded ${formatMilliseconds(summary.durationInMilliseconds)} at ${new Date(this.recording.timestamp).toLocaleString()}: busy for ${formatMilliseconds(summary.busyTimeInMilliseconds)}, idle for ${formatMilliseconds(summary.idleTimeInMilliseconds)}.`
    });

    const fileParagraph = contentEl.createEl('p');
    if (this.recording.filePath === null) {
      fileParagraph.appendText('The profile was not saved.');
    } else {
      fileParagraph.appendText('Saved to ');
      appendCodeBlock(fileParagraph, this.recording.filePath);
      fileParagraph.appendText('. To see every call, load it in DevTools: the Performance panel, Load profile.');
    }

    if (summary.rows.length === 0) {
      contentEl.createEl('p', { text: 'No busy samples were recorded.' });
      return;
    }

    contentEl.createEl('p', {
      text: 'Self time is the time in the code of that row itself. A plugin\'s total time is the time with any of its functions on the stack, so it includes the app code and the other plugins\' code that it called, and the totals can add up to more than the busy time.'
    });

    const table = contentEl.createEl('table');
    const headerRow = table.createEl('thead').createEl('tr');
    for (const header of ['Code', 'Self time', 'Share of busy time', 'Total time']) {
      headerRow.createEl('th', { text: header });
    }

    const body = table.createEl('tbody');
    for (const row of summary.rows) {
      const tableRow = body.createEl('tr');
      this.appendRowName(tableRow.createEl('td'), row);
      tableRow.createEl('td', { text: formatMilliseconds(row.selfTimeInMilliseconds) });
      const share = summary.busyTimeInMilliseconds > 0 ? row.selfTimeInMilliseconds / summary.busyTimeInMilliseconds * PERCENT : 0;
      tableRow.createEl('td', { text: `${share.toFixed(0)}%` });
      tableRow.createEl('td', { text: row.totalTimeInMilliseconds === null ? '' : formatMilliseconds(row.totalTimeInMilliseconds) });
    }
  }

  private appendRowName(cell: HTMLElement, row: CpuProfileRow): void {
    switch (row.kind) {
      case 'garbageCollector': {
        cell.appendText('Garbage collection');
        break;
      }
      case 'obsidian': {
        cell.appendText('Obsidian');
        break;
      }
      case 'plugin': {
        appendCodeBlock(cell, this.cpuProfileComponent.getPluginName(row.pluginId));
        break;
      }
      case 'program': {
        cell.appendText('Browser and V8 internals');
        break;
      }
      default: {
        cell.appendText('Other scripts');
        break;
      }
    }
  }
}
