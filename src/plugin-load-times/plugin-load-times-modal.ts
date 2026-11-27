import type { App } from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { Modal } from 'obsidian';

import type { PluginLoadTimesComponent } from './plugin-load-times-component.ts';
import type { StartupReport } from './plugin-load-times.ts';

import {
  formatMilliseconds,
  getShareInPercent
} from './plugin-load-times.ts';

interface PluginLoadTimesModalConstructorParams {
  readonly app: App;
  readonly pluginLoadTimesComponent: PluginLoadTimesComponent;
}

export class PluginLoadTimesModal extends Modal {
  private readonly pluginLoadTimesComponent: PluginLoadTimesComponent;

  public constructor(params: PluginLoadTimesModalConstructorParams) {
    super(params.app);
    this.pluginLoadTimesComponent = params.pluginLoadTimesComponent;
  }

  public override onOpen(): void {
    this.setTitle('Plugin load times');
    this.modalEl.addClass('advanced-debug-mode-plugin-load-times');
    const { contentEl } = this;
    contentEl.empty();

    const report = this.pluginLoadTimesComponent.getLatestStartupReport();
    if (report) {
      this.renderStartupReport(report);
    } else {
      contentEl.createEl('p', { text: 'No startup was measured. Turn the measurement on in the plugin settings, then reload the app.' });
    }

    const historyFilePath = this.pluginLoadTimesComponent.getHistoryFilePath();
    if (historyFilePath !== null) {
      const historyParagraph = contentEl.createEl('p');
      historyParagraph.appendText('Each measured startup is appended to ');
      appendCodeBlock(historyParagraph, historyFilePath);
      historyParagraph.appendText(', one JSON object per line.');
    }

    this.renderLaterLoads();
  }

  private renderLaterLoads(): void {
    const laterLoadTimes = this.pluginLoadTimesComponent.getPluginLoadTimes().getLaterLoadTimes();
    if (laterLoadTimes.length === 0) {
      return;
    }

    this.contentEl.createEl('h3', { text: 'Loaded since the startup' });
    const table = this.contentEl.createEl('table');
    const headerRow = table.createEl('thead').createEl('tr');
    for (const header of ['Time', 'Plugin', 'Load time']) {
      headerRow.createEl('th', { text: header });
    }

    const body = table.createEl('tbody');
    for (const loadTime of [...laterLoadTimes].reverse()) {
      const row = body.createEl('tr');
      row.createEl('td', { text: new Date(loadTime.timestamp).toLocaleTimeString() });
      row.createEl('td', { text: this.pluginLoadTimesComponent.getPluginName(loadTime.pluginId) });
      row.createEl('td', { text: formatMilliseconds(loadTime.loadTimeInMilliseconds) });
    }
  }

  private renderStartupReport(report: StartupReport): void {
    const { contentEl } = this;
    contentEl.createEl('p', {
      text: `Startup at ${new Date(report.timestamp).toLocaleString()}: layout ready after ${formatMilliseconds(report.timeToLayoutReadyInMilliseconds)}, ${String(report.plugins.length)} plugins loaded in ${formatMilliseconds(report.pluginsTotalInMilliseconds)}.`
    });

    if (report.appliedDelayInMilliseconds > 0) {
      contentEl.createEl('p', {
        text: `The plugin load delays added ${formatMilliseconds(report.appliedDelayInMilliseconds)} to the time to layout ready. The plugin load times below do not include them.`
      });
    }

    if (report.pluginsNotMeasured.length > 0) {
      const notMeasuredParagraph = contentEl.createEl('p');
      notMeasuredParagraph.appendText('Loaded before this plugin, so not measured: ');
      for (const [index, plugin] of report.pluginsNotMeasured.entries()) {
        if (index > 0) {
          notMeasuredParagraph.appendText(', ');
        }
        appendCodeBlock(notMeasuredParagraph, plugin.name);
      }
      notMeasuredParagraph.appendText('.');
    }

    if (report.plugins.length === 0) {
      return;
    }

    const table = contentEl.createEl('table');
    const headerRow = table.createEl('thead').createEl('tr');
    for (const header of ['Plugin', 'Version', 'Load time', 'Share']) {
      headerRow.createEl('th', { text: header });
    }

    const body = table.createEl('tbody');
    for (const plugin of report.plugins) {
      const row = body.createEl('tr');
      row.createEl('td', { text: plugin.name });
      row.createEl('td', { text: plugin.version });
      row.createEl('td', { text: formatMilliseconds(plugin.loadTimeInMilliseconds) });
      row.createEl('td', { text: `${getShareInPercent(plugin, report).toFixed(0)}%` });
    }
  }
}
