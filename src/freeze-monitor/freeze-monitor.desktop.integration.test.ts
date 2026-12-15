import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evalInObsidian,
  pollInObsidian
} from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

interface TrailAttribution {
  readonly source: string;
}

interface TrailRecord {
  readonly attributions: readonly TrailAttribution[];
  readonly durationInMilliseconds: number;
  readonly entryType: string;
}

const FREEZE_TIMEOUT_IN_MILLISECONDS = 30_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 120_000;
// Far above the 200 ms default threshold, so the probe's freeze is recorded however the frame boundaries fall.
const PROBE_FREEZE_IN_MILLISECONDS = 400;

// What only the real renderer can show: that Obsidian's Chromium reports `long-animation-frame`, that a plugin's busy
// timer is recorded as a freeze in the status bar and the trail, and what its attribution reads. Chromium drops the
// script entries of `plugin:<id>` code, so the freeze shows as Not attributed; should a later Chromium name the plugin,
// this test fails and the setting text and docs need updating.
describe('Freeze monitor', () => {
  it('should record a plugin timer that blocks the renderer', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = mkdtempSync(join(tmpdir(), 'adm-freeze-it-'));
    const trailPath = join(folder, 'freeze-trail.jsonl');

    function readTrail(): TrailRecord[] {
      // The freeze profiler writes its own `cpu-profile` lines into the same trail.
      return existsSync(trailPath)
        ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as TrailRecord).filter((record) => record.entryType !== 'cpu-profile')
        : [];
    }

    try {
      await evalInObsidian({
        async callback({ app, folder: diagnosticsFolder, probeFreezeInMilliseconds }): Promise<void> {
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
            memoryDiagnosticsFolder: diagnosticsFolder,
            shouldMonitorFreezes: true
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin(probeId);
        },
        input: { folder, probeFreezeInMilliseconds: PROBE_FREEZE_IN_MILLISECONDS }
      });

      const statusBarText = await pollInObsidian({
        poll: () => document.querySelector('.advanced-debug-mode-freeze-status')?.textContent ?? '',
        timeoutInMilliseconds: FREEZE_TIMEOUT_IN_MILLISECONDS,
        // The status bar is read before the trail, so both must show the freeze in the same round.
        until: (polledText) => polledText.includes('longest') && readTrail().some((record) => record.durationInMilliseconds >= PROBE_FREEZE_IN_MILLISECONDS)
      });

      const probeRecord = readTrail().find((record) => record.durationInMilliseconds >= PROBE_FREEZE_IN_MILLISECONDS);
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
});
