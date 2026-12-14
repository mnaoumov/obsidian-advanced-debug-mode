import {
  mkdtempSync,
  readdirSync,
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

interface SavedProfile {
  readonly nodes: readonly SavedProfileNode[];
  readonly samples: readonly number[];
}

interface SavedProfileCallFrame {
  readonly url: string;
}

interface SavedProfileNode {
  readonly callFrame: SavedProfileCallFrame;
}

const RECORDING_TIMEOUT_IN_MILLISECONDS = 30_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 120_000;
const RECORDING_DURATION_IN_SECONDS = 2;

// What only the real renderer can show: that the debugger records a profile over the DevTools protocol, that the
// saved `.cpuprofile` names the probe plugin's script with its `?id=`, and that the summary gives the busy probe its own
// row under its manifest name.
describe('CPU profile', () => {
  it('should record a busy plugin, save the profile and charge the plugin in the summary', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = mkdtempSync(join(tmpdir(), 'adm-cpu-profile-it-'));

    try {
      await evalInObsidian({
        async callback({ app, durationInSeconds, folder: diagnosticsFolder }): Promise<void> {
          const probeId = 'advanced-debug-mode-cpu-probe';
          const probeDirectory = `${app.vault.configDir}/plugins/${probeId}`;
          await app.vault.adapter.mkdir(probeDirectory);
          await app.vault.adapter.write(
            `${probeDirectory}/manifest.json`,
            JSON.stringify({ author: 'test', description: 'Probe for the CPU profile integration test.', id: probeId, minAppVersion: '0.0.0', name: 'CPU probe', version: '1.0.0' })
          );
          // Busy for 50 ms of every 100 ms, so about half the samples land in the probe's own code.
          await app.vault.adapter.write(
            `${probeDirectory}/main.js`,
            `const { Plugin } = require('obsidian');
module.exports = class extends Plugin { onload() { this.registerInterval(window.setInterval(() => { const end = performance.now() + 50; while (performance.now() < end) {} }, 100)); } };`
          );
          await app.plugins.loadManifests();
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            cpuProfileDurationInSeconds: durationInSeconds,
            memoryDiagnosticsFolder: diagnosticsFolder
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin(probeId);
          app.commands.executeCommandById('advanced-debug-mode:record-cpu-profile');
        },
        input: { durationInSeconds: RECORDING_DURATION_IN_SECONDS, folder }
      });

      const rows = await pollInObsidian({
        poll: () => [...document.querySelectorAll('.advanced-debug-mode-cpu-profile tbody tr')].map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent)),
        timeoutInMilliseconds: RECORDING_TIMEOUT_IN_MILLISECONDS,
        until: (polledRows) => polledRows.length > 0
      });

      const probeRow = rows.find((row) => row[0] === 'CPU probe');
      expect(probeRow).toBeDefined();
      // About 1000 ms of busy time in 2 s; far lower bound, as a busy machine stretches the intervals.
      expect(Number.parseFloat(probeRow?.[1] ?? '')).toBeGreaterThan(100);

      const fileNames = readdirSync(folder).filter((fileName) => fileName.endsWith('.cpuprofile'));
      expect(fileNames).toHaveLength(1);
      const profile = JSON.parse(readFileSync(join(folder, fileNames[0] ?? ''), 'utf-8')) as SavedProfile;
      expect(profile.samples.length).toBeGreaterThan(0);
      expect(profile.nodes.some((node) => node.callFrame.url.includes('id=advanced-debug-mode-cpu-probe'))).toBe(true);
    } finally {
      await evalInObsidian({
        async callback({ app }): Promise<void> {
          // Obsidian 1.15 has no `.modal-close-button`; the dimmed background closes the modal.
          document.querySelector<HTMLElement>('.advanced-debug-mode-cpu-profile')?.closest('.modal-container')?.querySelector<HTMLElement>('.modal-bg')?.click();
          const probeId = 'advanced-debug-mode-cpu-probe';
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
