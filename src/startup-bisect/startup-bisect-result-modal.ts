import type { App } from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { Modal } from 'obsidian';

import type { StartupBisectComponent } from './startup-bisect-component.ts';
import type {
  StartupBisectResult,
  StartupTimeRange
} from './startup-bisect.ts';

import { formatMilliseconds } from '../plugin-load-times/plugin-load-times.ts';
import {
  getPluginLoadTimeRange,
  getStartupTimeRanges,
  StartupBisectOutcome
} from './startup-bisect.ts';

interface StartupBisectResultModalConstructorParams {
  readonly app: App;
  readonly result: StartupBisectResult;
  readonly startupBisectComponent: StartupBisectComponent;
}

export class StartupBisectResultModal extends Modal {
  private readonly result: StartupBisectResult;
  private readonly startupBisectComponent: StartupBisectComponent;

  public constructor(params: StartupBisectResultModalConstructorParams) {
    super(params.app);
    this.result = params.result;
    this.startupBisectComponent = params.startupBisectComponent;
  }

  public override onOpen(): void {
    this.setTitle('Startup bisect result');
    this.modalEl.addClass('advanced-debug-mode-startup-bisect');
    const { contentEl, result } = this;
    contentEl.empty();

    const candidateName = this.startupBisectComponent.getPluginName(result.candidatePluginId);
    const verdict = contentEl.createEl('p');
    switch (result.outcome) {
      case StartupBisectOutcome.Culprit: {
        verdict.appendText('The slow startup comes from ');
        appendCodeBlock(verdict, candidateName);
        verdict.appendText(`: startups with it reached layout ready at or after ${formatMilliseconds(result.thresholdInMilliseconds)}, and the startup with only it disabled was faster.`);
        break;
      }
      case StartupBisectOutcome.NeverSlow: {
        verdict.appendText('No culprit: no startup with ');
        appendCodeBlock(verdict, candidateName);
        verdict.appendText(` enabled reached ${formatMilliseconds(result.thresholdInMilliseconds)}. The slowness did not come back during the bisect; try a lower threshold, or bisect again on a day it is slow.`);
        break;
      }
      // StartupBisectOutcome.StillSlowWithoutIt
      default: {
        verdict.appendText('No culprit: the startup with only ');
        appendCodeBlock(verdict, candidateName);
        verdict.appendText(
          ' disabled was slow as well. The slowness comes from more than one plugin together, from a plugin that was not a suspect, or from the vault itself; or the threshold is below a normal startup.'
        );
        break;
      }
    }

    const ranges = getStartupTimeRanges(result, result.candidatePluginId);
    const rangesParagraph = contentEl.createEl('p');
    rangesParagraph.appendText('Time to layout ready with ');
    appendCodeBlock(rangesParagraph, candidateName);
    rangesParagraph.appendText(`: ${formatRange(ranges.withIt)}; without it: ${formatRange(ranges.withoutIt)}.`);
    const loadTimeRange = getPluginLoadTimeRange(result, result.candidatePluginId);
    contentEl.createEl('p', {
      text: loadTimeRange
        ? `Its own load time: ${formatRange(loadTimeRange)}.`
        : 'Its own load time was not measured; turn on Measure plugin load times to have the next bisect record it.'
    });

    contentEl.createEl('h3', { text: 'Startups' });
    const table = contentEl.createEl('table');
    const headerRow = table.createEl('thead').createEl('tr');
    for (const header of ['Startup', 'Disabled', 'Layout ready', 'Verdict']) {
      headerRow.createEl('th', { text: header });
    }
    const body = table.createEl('tbody');
    if (result.baselineInMilliseconds !== null) {
      this.appendRow(body, 'Before the bisect', [], result.baselineInMilliseconds);
    }
    for (const [index, round] of result.rounds.entries()) {
      this.appendRow(body, String(index + 1), round.disabledPluginIds, round.startupTimeInMilliseconds);
    }

    contentEl.createEl('p', {
      text: `Started ${new Date(result.startTimestamp).toLocaleString()}, finished ${new Date(result.finishTimestamp).toLocaleString()}. The plugins enabled before the bisect are enabled again.`
    });
  }

  private appendRow(body: HTMLTableSectionElement, startup: string, disabledPluginIds: readonly string[], startupTimeInMilliseconds: number): void {
    const row = body.createEl('tr');
    row.createEl('td', { text: startup });
    const disabledCell = row.createEl('td');
    if (disabledPluginIds.length === 0) {
      disabledCell.appendText('None');
    }
    for (const [index, pluginId] of disabledPluginIds.entries()) {
      if (index > 0) {
        disabledCell.appendText(', ');
      }
      appendCodeBlock(disabledCell, this.startupBisectComponent.getPluginName(pluginId));
    }
    row.createEl('td', { text: formatMilliseconds(startupTimeInMilliseconds) });
    row.createEl('td', { text: this.getVerdict(startupTimeInMilliseconds) });
  }

  private getVerdict(startupTimeInMilliseconds: number): string {
    return startupTimeInMilliseconds >= this.result.thresholdInMilliseconds ? 'Slow' : 'Fast';
  }
}

function formatRange(range: null | StartupTimeRange): string {
  if (!range) {
    return 'no startup';
  }
  if (range.count === 1) {
    return formatMilliseconds(range.minInMilliseconds);
  }
  return `${formatMilliseconds(range.minInMilliseconds)} to ${formatMilliseconds(range.maxInMilliseconds)} over ${String(range.count)} startups`;
}
