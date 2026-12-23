import type { App } from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { Modal } from 'obsidian';

import type { PluginLoadTimesComponent } from './plugin-load-times-component.ts';
import type {
  PluginLoadTime,
  PluginLoadTimeStatistics,
  StartupReport,
  Statistics
} from './plugin-load-times.ts';

import {
  formatBytes,
  formatMilliseconds,
  formatMillisecondsOrEmpty,
  getShareInPercent,
  splitLoadTime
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

    const statistics = this.pluginLoadTimesComponent.getPluginLoadTimeStatistics();
    if (statistics && statistics.length > 0) {
      this.renderStatistics(statistics);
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
    for (const header of ['Time', 'Plugin', 'Evaluation', 'Onload', 'Load time']) {
      headerRow.createEl('th', { text: header });
    }

    const body = table.createEl('tbody');
    for (const loadTime of [...laterLoadTimes].reverse()) {
      const row = body.createEl('tr');
      row.createEl('td', { text: new Date(loadTime.timestamp).toLocaleTimeString() });
      appendCodeBlock(row.createEl('td'), this.pluginLoadTimesComponent.getPluginName(loadTime.pluginId));
      appendLoadTimeCells(row, loadTime);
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

    if (report.cpuProfilePath !== null) {
      const cpuProfileParagraph = contentEl.createEl('p');
      cpuProfileParagraph.appendText('This startup was profiled from the load of this plugin to layout ready. The CPU profile is ');
      appendCodeBlock(cpuProfileParagraph, report.cpuProfilePath);
      cpuProfileParagraph.appendText('; ');
      appendCodeBlock(cpuProfileParagraph, 'Show the last CPU profile');
      cpuProfileParagraph.appendText(' sums its CPU time per plugin, and DevTools opens it in the Performance panel.');
    }

    if (report.plugins.length === 0) {
      return;
    }

    contentEl.createEl('p', {
      text: 'Evaluation is reading and running main.js and constructing the plugin; it grows with the size of main.js. Onload is the plugin\'s own onload and its stylesheet.'
    });

    const table = contentEl.createEl('table');
    const headerRow = table.createEl('thead').createEl('tr');
    for (const header of ['Plugin', 'Version', 'main.js', 'Evaluation', 'Onload', 'Load time', 'Share']) {
      headerRow.createEl('th', { text: header });
    }

    const body = table.createEl('tbody');
    for (const plugin of report.plugins) {
      const row = body.createEl('tr');
      appendCodeBlock(row.createEl('td'), plugin.name);
      row.createEl('td', { text: plugin.version });
      row.createEl('td', { text: formatBytes(plugin.mainJsSizeInBytes) });
      row.createEl('td', { text: formatMillisecondsOrEmpty(plugin.evaluationTimeInMilliseconds) });
      row.createEl('td', { text: formatMillisecondsOrEmpty(plugin.onloadTimeInMilliseconds) });
      row.createEl('td', { text: formatMilliseconds(plugin.loadTimeInMilliseconds) });
      row.createEl('td', { text: `${getShareInPercent(plugin, report).toFixed(0)}%` });
    }
  }

  private renderStatistics(statistics: readonly PluginLoadTimeStatistics[]): void {
    const { contentEl } = this;
    contentEl.createEl('h3', { text: 'Over the recorded startups' });
    contentEl.createEl('p', {
      text: 'Load time per plugin over every startup in the history, slowest median first. A plugin with a low median and a high maximum was slow on some startups only; a high median means it is slow on every one.'
    });

    const table = contentEl.createEl('table');
    const headerRow = table.createEl('thead').createEl('tr');
    for (const header of ['Plugin', 'Startups', 'Min', 'Median', 'Max', 'Evaluation (median)', 'Onload (median)']) {
      headerRow.createEl('th', { text: header });
    }

    const body = table.createEl('tbody');
    for (const plugin of statistics) {
      const row = body.createEl('tr');
      appendCodeBlock(row.createEl('td'), this.pluginLoadTimesComponent.getPluginName(plugin.id));
      row.createEl('td', { text: String(plugin.loadTimes.count) });
      row.createEl('td', { text: formatMilliseconds(plugin.loadTimes.min) });
      row.createEl('td', { text: formatMilliseconds(plugin.loadTimes.median) });
      row.createEl('td', { text: formatMilliseconds(plugin.loadTimes.max) });
      row.createEl('td', { text: formatMedian(plugin.evaluationTimes) });
      row.createEl('td', { text: formatMedian(plugin.onloadTimes) });
    }
  }
}

function appendLoadTimeCells(row: HTMLTableRowElement, loadTime: PluginLoadTime): void {
  const { evaluationTimeInMilliseconds, onloadTimeInMilliseconds } = splitLoadTime(loadTime);
  row.createEl('td', { text: formatMillisecondsOrEmpty(evaluationTimeInMilliseconds) });
  row.createEl('td', { text: formatMillisecondsOrEmpty(onloadTimeInMilliseconds) });
  row.createEl('td', { text: formatMilliseconds(loadTime.loadTimeInMilliseconds) });
}

function formatMedian(statistics: null | Statistics): string {
  return statistics ? formatMilliseconds(statistics.median) : '';
}
