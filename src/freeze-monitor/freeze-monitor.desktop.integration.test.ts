import type { InteropElectronModule } from '@obsidian-typings/obsidian-public-latest';

import {
  existsSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { join } from 'node:path';
import {
  evalInObsidian,
  pollInObsidian,
  withoutFocusEmulation
} from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

import { prepareLogsFolder } from '../test-helpers/logs-folder.test.helper.ts';

// The Electron `BrowserWindow` members the test calls.
interface ElectronWindow {
  readonly hide: () => void;
  readonly showInactive: () => void;
}

interface TrailAttribution {
  readonly source: string;
}

interface TrailRecord {
  readonly attributions: readonly TrailAttribution[];
  readonly durationInMilliseconds: number;
  readonly entryType: string;
  readonly time: string;
}

const FREEZE_TIMEOUT_IN_MILLISECONDS = 30_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 120_000;
// Far above the 200 ms default threshold, so the probe's freeze is recorded however the frame boundaries fall.
const PROBE_FREEZE_IN_MILLISECONDS = 400;
// Chromium coarsens an entry's times on its own, so it reports the 400 ms block as 399.9 ms now and then.
const DURATION_TOLERANCE_IN_MILLISECONDS = 10;
const SETTLE_IN_MILLISECONDS = 1000;
// A heartbeat record is up to one interval short.
const HEARTBEAT_INTERVAL_IN_MILLISECONDS = 50;
const START_TOLERANCE_IN_MILLISECONDS = 200;

// Blocks the renderer in a timer of its own, once the window has the wanted state, and returns when that started.
async function freezeWindow(isHidden: boolean): Promise<number> {
  return evalInObsidian({
    async callback({ durationInMilliseconds, settleInMilliseconds, shouldHide }): Promise<number> {
      const browserWindow = (window.electron as Partial<InteropElectronModule> | undefined)?.remote?.getCurrentWindow() as ElectronWindow | undefined;
      if (shouldHide) {
        browserWindow?.hide();
      } else {
        browserWindow?.showInactive();
      }
      while (document.hidden !== shouldHide) {
        await sleep(20);
      }
      // Past the frames the change itself causes.
      await sleep(500);
      const freezeStartTimestamp = await new Promise<number>((resolve) => {
        window.setTimeout(() => {
          const startTimestamp = Date.now();
          const end = performance.now() + durationInMilliseconds;
          while (performance.now() < end) {
            // Keep the window busy.
          }
          resolve(startTimestamp);
        }, 0);
      });
      await sleep(settleInMilliseconds);
      return freezeStartTimestamp;
    },
    input: { durationInMilliseconds: PROBE_FREEZE_IN_MILLISECONDS, settleInMilliseconds: SETTLE_IN_MILLISECONDS, shouldHide: isHidden }
  });
}

function readTrail(folder: string): TrailRecord[] {
  const trailPath = join(folder, 'freezes', 'freeze-trail.jsonl');
  // The freeze profiler writes its own `cpu-profile` lines into the same trail.
  return existsSync(trailPath)
    ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as TrailRecord).filter((record) => record.entryType !== 'cpu-profile')
    : [];
}

// What only the real renderer can show: that Obsidian's Chromium reports `long-animation-frame`, that a plugin's busy
// timer is recorded as a freeze in the status bar and the trail, and what its attribution reads. Chromium drops the
// script entries of `plugin:<id>` code, so the freeze shows as Not attributed; should a later Chromium name the plugin,
// this test fails and the setting text and docs need updating. And that a freeze of a hidden
// window, which Chromium reports nothing for, is recorded once from the heartbeat, and a visible window's once from its frame.
describe('Freeze monitor', () => {
  it('should record a plugin timer that blocks the renderer', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = await prepareLogsFolder();

    function findProbeRecord(): null | TrailRecord {
      return readTrail(folder).find((record) => record.durationInMilliseconds >= PROBE_FREEZE_IN_MILLISECONDS - DURATION_TOLERANCE_IN_MILLISECONDS) ?? null;
    }

    try {
      await evalInObsidian({
        async callback({ app, probeFreezeInMilliseconds }): Promise<void> {
          const probeId = 'advanced-debug-mode-freeze-probe';
          const probeDirectory = `${app.vault.configDir}/plugins/${probeId}`;
          await app.vault.adapter.mkdir(probeDirectory);
          await app.vault.adapter.write(
            `${probeDirectory}/manifest.json`,
            JSON.stringify({ author: 'test', description: 'Probe for the freeze monitor integration test.', id: probeId, minAppVersion: '0.0.0', name: 'Freeze probe', version: '1.0.0' })
          );
          await app.vault.adapter.write(
            `${probeDirectory}/main.js`,
            `const { Plugin } = require('obsidian');
module.exports = class extends Plugin { onload() { window.setTimeout(() => { const end = performance.now() + ${String(probeFreezeInMilliseconds)}; while (performance.now() < end) {} }, 1000); } };`
          );
          await app.plugins.loadManifests();
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            shouldMonitorFreezes: true
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin(probeId);
        },
        input: { probeFreezeInMilliseconds: PROBE_FREEZE_IN_MILLISECONDS }
      });

      let statusBarText = '';
      try {
        await pollInObsidian({
          poll: () => document.querySelector('.advanced-debug-mode-freeze-status')?.textContent ?? '(no status bar item)',
          timeoutInMilliseconds: FREEZE_TIMEOUT_IN_MILLISECONDS,
          until: (polledText) => {
            statusBarText = polledText;
            // The status bar is read before the trail, so both must show the freeze in the same round.
            return polledText.includes('longest') && findProbeRecord() !== null;
          }
        });
      } catch (error) {
        // The probe blocks once and the cleanup deletes the trail, so what was recorded is told here or never.
        throw new Error(`The probe's freeze was not found. Status bar: ${statusBarText}. Trail: ${JSON.stringify(readTrail(folder))}`, { cause: error });
      }

      const probeRecord = findProbeRecord();
      expect(statusBarText).toMatch(/^Freezes: \d+, longest \d/);
      expect(probeRecord?.entryType).toBe('long-animation-frame');
      expect(probeRecord?.attributions[0]?.source).toBe('Not attributed');
    } finally {
      await evalInObsidian({
        async callback({ app }): Promise<void> {
          const probeId = 'advanced-debug-mode-freeze-probe';
          await app.plugins.disablePlugin(probeId);
          await app.vault.adapter.rmdir(`${app.vault.configDir}/plugins/${probeId}`, true);
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({});
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        }
      });
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it('should record a freeze of a hidden window from the heartbeat, and one of a visible window from its frame, each once', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = await prepareLogsFolder();

    function readRecordsStartedAt(timestamp: number): TrailRecord[] {
      return readTrail(folder).filter((record) => Math.abs(Date.parse(record.time) - timestamp) < START_TOLERANCE_IN_MILLISECONDS && record.durationInMilliseconds >= PROBE_FREEZE_IN_MILLISECONDS - HEARTBEAT_INTERVAL_IN_MILLISECONDS);
    }

    try {
      await evalInObsidian({
        async callback({ app }): Promise<void> {
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            shouldMonitorFreezes: true,
            shouldProfileFreezes: false
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        }
      });

      // The harness emulates a focused, visible page on Windows, so a hidden window reads as hidden only in here. Both
      // Freezes run inside, so the window is shown again before the emulation comes back.
      await withoutFocusEmulation({
        async callback() {
          for (const isHidden of [true, false]) {
            // It waits after the freeze, so whatever records it has done so by the time it returns.
            const startTimestamp = await freezeWindow(isHidden);
            const records = readRecordsStartedAt(startTimestamp);
            expect(records.map((record) => record.entryType)).toEqual([isHidden ? 'heartbeat' : 'long-animation-frame']);
            expect(records.every((record) => record.attributions[0]?.source === 'Not attributed')).toBe(true);
          }
        }
      });
    } finally {
      await evalInObsidian({
        async callback({ app }): Promise<void> {
          ((window.electron as Partial<InteropElectronModule> | undefined)?.remote?.getCurrentWindow() as ElectronWindow | undefined)?.showInactive();
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({});
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        }
      });
      rmSync(folder, { force: true, recursive: true });
    }
  });
});
