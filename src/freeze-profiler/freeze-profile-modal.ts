import type { App } from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { Modal } from 'obsidian';

import type { FreezeProfilerComponent } from './freeze-profiler-component.ts';

import {
  appendFreezeCulprit,
  appendShare,
  formatFreezeProfileSummary
} from './freeze-blame.ts';

interface FreezeProfileModalConstructorParams {
  readonly app: App;
  readonly freezeProfilerComponent: FreezeProfilerComponent;
}

const MILLISECONDS_IN_SECOND = 1000;
// The cost is a small fraction of a percent, so it needs two digits to show at all.
const OVERHEAD_SHARE_DIGITS = 2;
const PERCENT = 100;
// The newest segments are the ones being chased.
const SHOWN_RECORD_COUNT = 10;

export class FreezeProfileModal extends Modal {
  private readonly freezeProfilerComponent: FreezeProfilerComponent;

  public constructor(params: FreezeProfileModalConstructorParams) {
    super(params.app);
    this.freezeProfilerComponent = params.freezeProfilerComponent;
  }

  public override onOpen(): void {
    this.setTitle('Freeze profile');
    this.modalEl.addClass('advanced-debug-mode-freeze-profile');
    const { contentEl } = this;
    contentEl.empty();
    const component = this.freezeProfilerComponent;
    function getPluginName(pluginId: string): null | string {
      return component.getPluginName(pluginId);
    }

    const windowInSeconds = component.getWindowInMilliseconds() / MILLISECONDS_IN_SECOND;
    const totals = component.getTotals();
    contentEl.createEl('p', {
      text: `Blocked for ${(totals.blockedTimeInMilliseconds / MILLISECONDS_IN_SECOND).toFixed(1)} of the last ${String(windowInSeconds)} s.`
    });
    if (totals.culprits.length > 0) {
      const list = contentEl.createEl('ul');
      for (const total of totals.culprits) {
        const item = list.createEl('li');
        appendFreezeCulprit(item, total.culprit, getPluginName);
        item.appendText(`: ${(total.timeInMilliseconds / MILLISECONDS_IN_SECOND).toFixed(1)} s`);
      }
    }

    const noticeHistoryEl = createDiv({ cls: 'advanced-debug-mode-freeze-notices' });
    component.renderNoticeHistory(noticeHistoryEl);
    if (noticeHistoryEl.childElementCount > 0) {
      contentEl.createEl('p', { text: 'Named in a notice since the plugin loaded:' });
      contentEl.append(noticeHistoryEl);
    }

    contentEl.createEl('p', {
      text: 'Each blocked sample is charged to the innermost plugin on its stack, so a plugin that only wraps another one\'s function is not charged for it. Garbage collection runs off any stack, so it is charged to the culprit that led the same freeze. The stack under each culprit is where it spent the most time, innermost frame first.'
    });

    const overhead = component.getOverhead();
    const overheadShare = overhead.recordedInMilliseconds > 0 ? overhead.ownTimeInMilliseconds / overhead.recordedInMilliseconds * PERCENT : 0;
    contentEl.createEl('p', {
      text: `The profiler's own cost: ${overhead.ownTimeInMilliseconds.toFixed(0)} ms over ${String(overhead.segmentCount)} segment(s) of ${(overhead.recordedInMilliseconds / MILLISECONDS_IN_SECOND).toFixed(0)} s, ${overheadShare.toFixed(OVERHEAD_SHARE_DIGITS)}% of the time, plus the sampling itself.`
    });
    contentEl.createEl('p', {
      text: `It also waited ${(overhead.waitInMilliseconds / MILLISECONDS_IN_SECOND).toFixed(1)} s for the window to finish other code, which costs nothing. Not recorded between segments: ${overhead.unrecordedInMilliseconds.toFixed(0)} ms.`
    });

    const stretchedSegmentDuration = component.getStretchedSegmentDuration();
    if (stretchedSegmentDuration !== null) {
      contentEl.createEl('p', {
        text: `While DevTools is open, each new segment blocks the window, for longer the more memory Obsidian uses. To keep that near 2% of the time, the current segment lasts up to ${(stretchedSegmentDuration / MILLISECONDS_IN_SECOND).toFixed(0)} s, and its freezes show here and in a notice only once it ends. It ends within 10 s after DevTools is closed.`
      });
    }

    const buttons = contentEl.createDiv();
    buttons.createEl('button', { text: 'Copy report' }, (button) => {
      button.addEventListener('click', () => {
        invokeAsyncSafely(() => component.copyReport());
      });
    });

    const records = component.getRecords();
    if (records.length === 0) {
      contentEl.createEl('p', { text: component.isRunning() ? 'No freezes recorded yet.' : 'The freeze profiler is not running: it is off in the settings, or this is not the desktop app.' });
      return;
    }

    for (const record of records.slice(-SHOWN_RECORD_COUNT).reverse()) {
      contentEl.createEl('h4', { text: formatFreezeProfileSummary(record) });
      for (const share of record.analysis.shares) {
        const details = contentEl.createEl('details');
        appendShare(details.createEl('summary'), share, record.analysis.blockedTimeInMilliseconds, getPluginName);
        const stack = details.createEl('pre');
        stack.setText(share.heaviestStack.map((frame) => `at ${frame}`).join('\n'));
      }
      if (record.activity) {
        contentEl.createEl('p', { text: `Last activity: ${record.activity}` });
      }
      if (record.profileFilePath === null) {
        continue;
      }
      const fileParagraph = contentEl.createEl('p');
      fileParagraph.appendText('Profile: ');
      appendCodeBlock(fileParagraph, record.profileFilePath);
      fileParagraph.appendText('. Load it in DevTools: the Performance panel, Load profile.');
    }
  }
}
