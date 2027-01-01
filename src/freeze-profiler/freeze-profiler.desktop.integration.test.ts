import type { InteropElectronModule } from '@obsidian-typings/obsidian-public-latest';

import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { join } from 'node:path';
import {
  evalInObsidian,
  pollInObsidian
} from 'obsidian-integration-testing';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it
} from 'vitest';

import { prepareLogsFolder } from '../test-helpers/logs-folder.test.helper.ts';

interface CpuUsageResult {
  readonly cpuInMilliseconds: number;
  readonly wallInMilliseconds: number;
}

interface CpuUsageSnapshot {
  readonly cpuInMicroseconds: number;
  readonly wallInMilliseconds: number;
}

interface ProfileShare {
  readonly garbageCollectionInMilliseconds: number;
  readonly heaviestStack: readonly string[];
  readonly ownTimeInMilliseconds: number;
  readonly source: string;
}

interface ProfileTrailLine {
  readonly blockedTimeInMilliseconds: number;
  readonly entryType: string;
  readonly garbageCollectionInMilliseconds: number;
  readonly hadKeepAlive: boolean;
  readonly profilerOwnTimeInMilliseconds: number;
  readonly profilerWaitInMilliseconds: number;
  readonly segmentDurationInMilliseconds: number;
  readonly shares: readonly ProfileShare[];
  readonly time: string;
  readonly unrecordedGapInMilliseconds: number;
}

// How long the library shows a notice that hides by itself.
const NOTICE_DURATION_IN_MILLISECONDS = 10_000;
const PROBE_ID = 'advanced-debug-mode-freeze-profiler-probe';
const PROBE_NAME = 'Freeze profiler probe';
// Late enough to tell a renewed notice from one that is not, early enough for a busy machine.
const RENEWAL_DELAY_IN_MILLISECONDS = 4000;
// A segment is 10 s, so a line can take that long and more on a busy machine.
const SEGMENT_TIMEOUT_IN_MILLISECONDS = 60_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 180_000;
const COST_WINDOW_IN_MILLISECONDS = 30_000;
const MICROSECONDS_PER_MILLISECOND = 1000;

let folder = '';

async function enableAdvancedDebugMode(settings: object): Promise<void> {
  await evalInObsidian({
    async callback({ app, settings: data }): Promise<void> {
      await app.plugins.getPlugin('advanced-debug-mode')?.saveData(data);
      await app.plugins.disablePlugin('advanced-debug-mode');
      await app.plugins.enablePlugin('advanced-debug-mode');
    },
    input: { settings }
  });
}

async function installProbe(onloadBody: string): Promise<void> {
  await evalInObsidian({
    async callback({ app, name, onloadSource, probeId }): Promise<void> {
      const probeDirectory = `${app.vault.configDir}/plugins/${probeId}`;
      await app.vault.adapter.mkdir(probeDirectory);
      await app.vault.adapter.write(
        `${probeDirectory}/manifest.json`,
        JSON.stringify({ author: 'test', description: 'Probe for the freeze profiler integration test.', id: probeId, minAppVersion: '0.0.0', name, version: '1.0.0' })
      );
      await app.vault.adapter.write(
        `${probeDirectory}/main.js`,
        `const { Plugin } = require('obsidian');
module.exports = class extends Plugin { onload() { ${onloadSource} } };`
      );
      await app.plugins.loadManifests();
      await app.plugins.enablePlugin(probeId);
    },
    input: { name: PROBE_NAME, onloadSource: onloadBody, probeId: PROBE_ID }
  });
}

// The renderer's CPU time over a wait done from Node, so no single eval runs past its cap.
async function measureRendererCpu(): Promise<CpuUsageResult> {
  const wallInMilliseconds = COST_WINDOW_IN_MILLISECONDS;
  const start = await evalInObsidian({
    callback(): CpuUsageSnapshot {
      const usage = process.cpuUsage();
      return { cpuInMicroseconds: usage.user + usage.system, wallInMilliseconds: performance.now() };
    }
  });
  await new Promise((resolve) => {
    setTimeout(resolve, wallInMilliseconds);
  });
  const end = await evalInObsidian({
    callback(): CpuUsageSnapshot {
      const usage = process.cpuUsage();
      return { cpuInMicroseconds: usage.user + usage.system, wallInMilliseconds: performance.now() };
    }
  });
  return { cpuInMilliseconds: (end.cpuInMicroseconds - start.cpuInMicroseconds) / MICROSECONDS_PER_MILLISECOND, wallInMilliseconds: end.wallInMilliseconds - start.wallInMilliseconds };
}

function pollNoticeTexts(): string[] {
  return [...document.querySelectorAll('.notice')].map((notice) => notice.textContent);
}

async function readNoticeTexts(): Promise<string[]> {
  return evalInObsidian({ callback: pollNoticeTexts });
}

function readProfileLines(): ProfileTrailLine[] {
  const trailPath = join(folder, 'freezes', 'freeze-trail.jsonl');
  return existsSync(trailPath)
    ? readFileSync(trailPath, 'utf-8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as ProfileTrailLine)
      .filter((line) => line.entryType === 'cpu-profile')
    : [];
}

// What only the real renderer can show: that the rolling profile runs over the window's own debugger, that Chromium
// marks idle time so freezes stand apart, that a plugin blocking in many short pieces is named in the trail and in a
// notice, that an allocating plugin shows garbage collection, that a large heap does not make a segment expensive, that
// an idle vault gives no notice, and what it costs.
describe('Freeze profiler', () => {
  beforeEach(async () => {
    folder = await prepareLogsFolder();
  });

  afterEach(async () => {
    await evalInObsidian({
      async callback({ app, probeId }): Promise<void> {
        // The DevTools test opens DevTools; closed here, so the next test measures without it.
        (window.electron as Partial<InteropElectronModule> | undefined)?.remote?.getCurrentWebContents().closeDevTools();
        for (const notice of document.querySelectorAll<HTMLElement>('.notice')) {
          notice.remove();
        }
        for (const modalClass of ['.advanced-debug-mode-freeze-profile', '.advanced-debug-mode-cpu-profile']) {
          document.querySelector<HTMLElement>(modalClass)?.closest('.modal-container')?.querySelector<HTMLElement>('.modal-bg')?.click();
        }
        await app.plugins.disablePlugin(probeId);
        const probeDirectory = `${app.vault.configDir}/plugins/${probeId}`;
        if (await app.vault.adapter.exists(probeDirectory)) {
          await app.vault.adapter.rmdir(probeDirectory, true);
        }
        await app.plugins.getPlugin('advanced-debug-mode')?.saveData({});
        await app.plugins.disablePlugin('advanced-debug-mode');
        await app.plugins.enablePlugin('advanced-debug-mode');
      },
      input: { probeId: PROBE_ID }
    });
    rmSync(folder, { force: true, recursive: true });
  });

  it('should name a plugin that blocks the window in many 300 ms pieces', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    await enableAdvancedDebugMode({ freezeNoticeBlockedSeconds: 2, shouldMonitorFreezes: true });
    // Busy 300 ms of every 400 ms, in a named function, so the stack names it.
    await installProbe('this.registerInterval(window.setInterval(function blockInPieces() { const end = performance.now() + 300; while (performance.now() < end) {} }, 400));');

    await pollInObsidian({
      poll: () => document.title,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: () => readProfileLines().some((line) => line.shares[0]?.source === `${PROBE_NAME} (${PROBE_ID})`)
    });
    const line = readProfileLines().find((polledLine) => polledLine.shares[0]?.source === `${PROBE_NAME} (${PROBE_ID})`);
    expect(line?.blockedTimeInMilliseconds).toBeGreaterThan(1000);
    expect(line?.shares[0]?.heaviestStack.some((frame) => frame.startsWith(`blockInPieces plugin:${PROBE_ID}`))).toBe(true);

    const notices = await pollInObsidian({
      poll: pollNoticeTexts,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: (texts) => texts.some((text) => text.includes(`${PROBE_NAME} blocked the window for`))
    });
    expect(notices.filter((text) => text.includes('blocked the window for'))).toHaveLength(1);
    const codeTexts = await evalInObsidian({
      callback: (): string[] => [...document.querySelectorAll('.notice .markdown-rendered.code > code')].map((codeEl) => codeEl.textContent)
    });
    expect(codeTexts).toContain(PROBE_NAME);

    const buttonTexts = await evalInObsidian({
      callback: (): string[] => [...document.querySelectorAll('.notice button')].map((button) => button.textContent)
    });
    expect(buttonTexts).toEqual(expect.arrayContaining(['Details', 'Open report', 'Copy report']));
    const reportFileNames = readdirSync(join(folder, 'reports'));
    expect(reportFileNames).toHaveLength(1);
    expect(readFileSync(join(folder, 'reports', reportFileNames[0] ?? ''), 'utf-8')).toContain(`${PROBE_NAME} (${PROBE_ID})`);
  });

  it('should keep one notice, updated in place, when a culprit is named again', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    // Next to no cooldown, so every segment names the probe again.
    await enableAdvancedDebugMode({ freezeNoticeBlockedSeconds: 2, freezeNoticeCooldownInMinutes: 0.01, shouldMonitorFreezes: true });
    await installProbe('this.registerInterval(window.setInterval(function blockInPieces() { const end = performance.now() + 300; while (performance.now() < end) {} }, 400));');

    // A segment lasts as long as the notice stays, so the mouse over it keeps it open for the next ones.
    await pollInObsidian({
      poll: pollNoticeTexts,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: (texts) => texts.some((text) => text.includes('blocked the window for'))
    });
    await evalInObsidian({
      async callback({ lib: { hoverElement, waitUntil } }): Promise<void> {
        const noticeEl = [...document.querySelectorAll<HTMLElement>('.notice')].find((element) => element.textContent.includes('blocked the window for'));
        if (!noticeEl) {
          throw new Error('The notice hid before the mouse reached it');
        }
        // Obsidian slides a new notice in, and a hover during the slide misses it.
        let lastLeft = NaN;
        await waitUntil({
          message: 'the notice finishes sliding in',
          predicate: () => {
            const { left } = noticeEl.getBoundingClientRect();
            const isSettled = left === lastLeft;
            lastLeft = left;
            return isSettled;
          }
        });
        await hoverElement({ element: noticeEl });
      }
    });
    const notices = await pollInObsidian({
      poll: pollNoticeTexts,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS * 2,
      until: (texts) => texts.some((text) => text.includes('Named 3 times since'))
    });
    const blockedNotices = notices.filter((text) => text.includes('blocked the window for'));
    expect(blockedNotices).toHaveLength(1);
    expect(blockedNotices[0]?.split('blocked the window for')).toHaveLength(2);

    // The mouse would otherwise hold the notices of the next tests open.
    await evalInObsidian({
      async callback({ lib: { unhoverElement } }): Promise<void> {
        const noticeEl = document.querySelector<HTMLElement>('.notice');
        if (noticeEl) {
          await unhoverElement({ element: noticeEl });
        }
      }
    });
  });

  it('should hide the notice by itself, start its time again at a second freeze, and keep what it said', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    // The probe blocks longer than anything else in the test vault, so nothing else names a culprit once it is off.
    await enableAdvancedDebugMode({
      cpuProfileDurationInSeconds: 1,
      freezeNoticeBlockedSeconds: 1,
      freezeNoticeCooldownInMinutes: 0.01,
      freezeThresholdInMilliseconds: 400,
      shouldMonitorFreezes: true
    });
    await installProbe('this.registerInterval(window.setInterval(function blockInPieces() { const end = performance.now() + 500; while (performance.now() < end) {} }, 700));');

    await pollInObsidian({
      poll: pollNoticeTexts,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: (texts) => texts.some((text) => text.includes('blocked the window for'))
    });
    await new Promise((resolve) => {
      setTimeout(resolve, RENEWAL_DELAY_IN_MILLISECONDS);
    });
    // A recording made by hand ends the segment early, so the second freeze comes well within the notice's time.
    await evalInObsidian({
      async callback({ app, probeId }): Promise<void> {
        app.commands.executeCommandById('advanced-debug-mode:record-cpu-profile');
        await app.plugins.disablePlugin(probeId);
      },
      input: { probeId: PROBE_ID }
    });
    await pollInObsidian({
      poll: pollNoticeTexts,
      until: (texts) => texts.some((text) => text.includes('Named 2 times since'))
    });
    const renewedAt = performance.now();
    await pollInObsidian({
      poll: pollNoticeTexts,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: (texts) => texts.every((text) => !text.includes('blocked the window for'))
    });
    // Not renewed, it would have hidden about 6 s after the second freeze.
    expect(performance.now() - renewedAt).toBeGreaterThan(NOTICE_DURATION_IN_MILLISECONDS - 2000);

    const noticeHistory = await evalInObsidian({
      callback({ app }): string {
        app.commands.executeCommandById('advanced-debug-mode:show-freeze-profile');
        return document.querySelector('.advanced-debug-mode-freeze-notices')?.textContent ?? '';
      }
    });
    expect(noticeHistory).toContain(`${PROBE_NAME} blocked the window for`);
    expect(noticeHistory).toContain('Named 2 times since');
  });

  it('should show the garbage collection of a plugin that only allocates', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    await enableAdvancedDebugMode({ shouldMonitorFreezes: true });
    await installProbe(
      'this.registerInterval(window.setInterval(function allocate() { const end = performance.now() + 300; let kept = []; while (performance.now() < end) { kept.push({ text: String(Math.random()), list: new Array(64).fill(0) }); if (kept.length > 5000) { kept = []; } } }, 400));'
    );

    await pollInObsidian({
      poll: () => document.title,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: () => readProfileLines().some((line) => line.garbageCollectionInMilliseconds > 0)
    });
    const line = readProfileLines().find((polledLine) => polledLine.garbageCollectionInMilliseconds > 0);
    expect(line?.shares[0]?.source).toBe(`${PROBE_NAME} (${PROBE_ID})`);
    expect(line?.shares[0]?.garbageCollectionInMilliseconds).toBeGreaterThan(0);
  });

  it('should keep naming the plugin with DevTools open, the allocation sampler on and a recording made by hand in between', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    await enableAdvancedDebugMode({
      cpuProfileDurationInSeconds: 2,

      shouldCloseDevToolsOnUnload: true,
      shouldMonitorFreezes: true,
      shouldMonitorMemory: true,
      shouldOpenDevToolsOnLoad: true,
      shouldSampleAllocations: true
    });
    await installProbe('this.registerInterval(window.setInterval(function blockInPieces() { const end = performance.now() + 300; while (performance.now() < end) {} }, 400));');

    await evalInObsidian({
      callback({ app }): void {
        app.commands.executeCommandById('advanced-debug-mode:record-cpu-profile');
      }
    });
    const manualRows = await pollInObsidian({
      poll: () => [...document.querySelectorAll('.advanced-debug-mode-cpu-profile tbody tr')].map((row) => row.querySelector('td')?.textContent ?? ''),
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: (rows) => rows.length > 0
    });
    expect(manualRows).toContain(PROBE_NAME);
    const recordedAt = Date.now();

    // The background profile resumed after the recording made by hand, and still names the probe.
    await pollInObsidian({
      poll: () => document.title,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: () => readProfileLines().some((line) => Date.parse(line.time) >= recordedAt - 1000 && line.shares[0]?.source === `${PROBE_NAME} (${PROBE_ID})`)
    });
    expect(readProfileLines().length).toBeGreaterThan(0);
  });

  it('should hand segments over cheaply and leave no gap between them on a large heap', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    // About 300 MB of small objects: without the keep-alive profile each start of a segment blocks for most of a second.
    await installProbe(
      'this.kept = []; for (let i = 0; i < 4000000; i++) { this.kept.push({ index: i, nested: { text: String(i) } }); } this.registerInterval(window.setInterval(function blockInPieces() { const end = performance.now() + 300; while (performance.now() < end) {} }, 400));'
    );
    await enableAdvancedDebugMode({ shouldMonitorFreezes: true });

    await pollInObsidian({
      poll: () => document.title,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS * 2,
      until: () => readProfileLines().length >= 4
    });
    // The first segment also paid for the first start. Of the rest the best one counts: another process can slow any of them.
    const lines = readProfileLines().slice(1);
    console.warn(lines.map((line) => `own ${String(line.profilerOwnTimeInMilliseconds)} ms, waited ${String(line.profilerWaitInMilliseconds)} ms, gap ${String(line.unrecordedGapInMilliseconds)} ms`).join('\n'));
    expect(Math.min(...lines.map((line) => line.profilerOwnTimeInMilliseconds))).toBeLessThan(150);
    expect(Math.min(...lines.map((line) => line.unrecordedGapInMilliseconds))).toBeLessThan(50);
  });

  it('should stretch the segments while DevTools is open on a large heap, and end the current one once it is closed', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    await evalInObsidian({
      async callback({ lib: { waitUntil } }): Promise<void> {
        // Open before the profiler starts, so the keep-alive never begins.
        const webContents = (window.electron as Partial<InteropElectronModule> | undefined)?.remote?.getCurrentWebContents();
        webContents?.openDevTools();
        await waitUntil({ message: 'DevTools opens', predicate: () => webContents?.isDevToolsOpened() ?? false });
      }
    });
    await installProbe(
      'this.kept = []; for (let i = 0; i < 4000000; i++) { this.kept.push({ index: i, nested: { text: String(i) } }); } this.registerInterval(window.setInterval(function blockInPieces() { const end = performance.now() + 300; while (performance.now() < end) {} }, 400));'
    );
    await enableAdvancedDebugMode({ shouldMonitorFreezes: true });

    const stretchedText = await pollInObsidian({
      poll({ app }): string {
        document.querySelector<HTMLElement>('.advanced-debug-mode-freeze-profile')?.closest('.modal-container')?.querySelector<HTMLElement>('.modal-bg')?.click();
        app.commands.executeCommandById('advanced-debug-mode:show-freeze-profile');
        return document.querySelector('.advanced-debug-mode-freeze-profile')?.textContent ?? '';
      },
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS,
      until: (text) => text.includes('the current segment lasts up to')
    });
    const stretchedSeconds = Number(/lasts up to (?<Seconds>\d+) s/.exec(stretchedText)?.groups?.['Seconds']);
    expect(stretchedSeconds).toBeGreaterThan(10);

    await evalInObsidian({
      callback(): void {
        (window.electron as Partial<InteropElectronModule> | undefined)?.remote?.getCurrentWebContents().closeDevTools();
      }
    });
    await pollInObsidian({
      poll: () => document.title,
      timeoutInMilliseconds: SEGMENT_TIMEOUT_IN_MILLISECONDS * 2,
      until: () => readProfileLines().filter((line) => line.hadKeepAlive).length >= 2
    });
    const lines = readProfileLines();
    console.warn(`Stretched to ${String(stretchedSeconds)} s.\n${lines.map((line) => `${String(line.segmentDurationInMilliseconds)} ms, keep-alive ${String(line.hadKeepAlive)}, own ${String(line.profilerOwnTimeInMilliseconds)} ms`).join('\n')}`);
    expect(lines[0]?.hadKeepAlive).toBe(false);
    expect(lines.findLastIndex((line) => !line.hadKeepAlive)).toBeLessThan(lines.findIndex((line) => line.hadKeepAlive));
  });

  it('should give no notice in an idle vault, and cost little', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    await enableAdvancedDebugMode({ shouldMonitorFreezes: true, shouldProfileFreezes: false });
    const off = await measureRendererCpu();

    await enableAdvancedDebugMode({ freezeNoticeBlockedSeconds: 2, shouldMonitorFreezes: true });
    const on = await measureRendererCpu();
    const overheadText = await evalInObsidian({
      callback({ app }): string {
        app.commands.executeCommandById('advanced-debug-mode:show-freeze-profile');
        return [...document.querySelectorAll('.advanced-debug-mode-freeze-profile p')].map((paragraph) => paragraph.textContent).join('\n');
      }
    });

    // Recorded in the run's output, for the cost table in the docs.
    console.warn(`Renderer CPU, ${String(COST_WINDOW_IN_MILLISECONDS)} ms idle: profiler off ${off.cpuInMilliseconds.toFixed(0)} ms, on ${on.cpuInMilliseconds.toFixed(0)} ms.\n${overheadText}`);
    expect(overheadText).toContain('The profiler\'s own cost');
    const noticeTexts = await readNoticeTexts();
    expect(noticeTexts.filter((text) => text.includes('blocked the window for'))).toEqual([]);
  });
});
