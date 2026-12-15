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

interface ErrorLog {
  readonly messages: string[];
  readonly restore: () => void;
}

interface PluginSettingsEditor {
  readonly editAndSave: (editor: (settings: Record<string, unknown>) => void) => Promise<void>;
}

interface PluginWithSettings {
  readonly pluginSettingsComponent: PluginSettingsEditor;
}

interface SavedProfile {
  readonly endTime: number;
  readonly nodes: readonly SavedProfileNode[];
  readonly samples: readonly number[];
  readonly startTime: number;
}

interface SavedProfileCallFrame {
  readonly url: string;
}

interface SavedProfileNode {
  readonly callFrame: SavedProfileCallFrame;
}

interface TestFixturesNamespace {
  readonly testFixtures?: Record<string, unknown>;
}

const RECORDING_TIMEOUT_IN_MILLISECONDS = 30_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 120_000;
const RECORDING_DURATION_IN_SECONDS = 2;
// Past the freeze profiler's 10 s segment, so its first rotation falls inside the recording.
const LONG_RECORDING_DURATION_IN_SECONDS = 13;
const LONG_RECORDING_TIMEOUT_IN_MILLISECONDS = 60_000;
const MICROSECONDS_PER_SECOND = 1_000_000;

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

  // A profiled startup starts recording in this plugin's `onload`, and the freeze profiler starts its own rolling
  // recording later in the same `onload`, on the same `Profiler` domain. The harness cannot restart the app, so this
  // reproduces that order by hand: a recording runs, then the freeze profiler starts. Without the pause on registration,
  // the protocol refuses the freeze profiler's `Profiler.setSamplingInterval` while the recording runs, and the freeze
  // profiler stops for the rest of the session ("The freeze profiler stopped" in the console).
  it('should keep a recording whole and the freeze profiler alive when the freeze profiler starts during it', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = mkdtempSync(join(tmpdir(), 'adm-cpu-profile-lease-it-'));

    try {
      await evalInObsidian({
        async callback({ app, durationInSeconds, folder: diagnosticsFolder }): Promise<void> {
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            cpuProfileDurationInSeconds: durationInSeconds,
            memoryDiagnosticsFolder: diagnosticsFolder
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
          const messages: string[] = [];
          // Records the errors the plugin logs, to look for the freeze profiler's, and is put back in the cleanup.
          const originalError = console.error;
          console.error = (...arguments_: unknown[]): void => {
            messages.push(String(arguments_[0]));
            originalError(...arguments_);
          };
          const errorLog: ErrorLog = {
            messages,
            restore: (): void => {
              console.error = originalError;
            }
          };
          const namespace = (Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined) ?? {};
          Reflect.set(window, '__advancedDebugMode', { ...namespace, testFixtures: { ...namespace.testFixtures, leaseErrorLog: errorLog } });
          app.commands.executeCommandById('advanced-debug-mode:record-cpu-profile');
          // The callback runs in the renderer, so the guard is written here rather than imported.
          function hasSettingsComponent(value: unknown): value is PluginWithSettings {
            return typeof value === 'object' && value !== null && 'pluginSettingsComponent' in value;
          }
          const plugin = app.plugins.getPlugin('advanced-debug-mode');
          if (!hasSettingsComponent(plugin)) {
            throw new Error('Advanced Debug Mode is not loaded');
          }
          // Through the settings component, as the settings tab does, so the freeze monitor reloads with the profiler on.
          await plugin.pluginSettingsComponent.editAndSave((settings) => {
            settings['shouldMonitorFreezes'] = true;
            settings['shouldProfileFreezes'] = true;
          });
        },
        input: { durationInSeconds: LONG_RECORDING_DURATION_IN_SECONDS, folder }
      });

      await pollInObsidian({
        poll: () => document.querySelector('.advanced-debug-mode-cpu-profile') !== null,
        timeoutInMilliseconds: LONG_RECORDING_TIMEOUT_IN_MILLISECONDS,
        until: (isOpen) => isOpen
      });

      const fileNames = readdirSync(folder).filter((fileName) => fileName.startsWith('cpu-profile-') && fileName.endsWith('.cpuprofile'));
      expect(fileNames).toHaveLength(1);
      const profile = JSON.parse(readFileSync(join(folder, fileNames[0] ?? ''), 'utf-8')) as SavedProfile;
      // The whole recording, not the 3 s left after a rotation at 10 s.
      expect(profile.endTime - profile.startTime).toBeGreaterThan((LONG_RECORDING_DURATION_IN_SECONDS - 1) * MICROSECONDS_PER_SECOND);
      const errors = await evalInObsidian({
        callback: (): string[] => {
          const errorLog = (Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined)?.testFixtures?.['leaseErrorLog'] as ErrorLog | undefined;
          return [...(errorLog?.messages ?? [])];
        }
      });
      expect(errors).not.toContain('The freeze profiler stopped');
    } finally {
      await evalInObsidian({
        async callback({ app }): Promise<void> {
          const fixtures = (Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined)?.testFixtures;
          (fixtures?.['leaseErrorLog'] as ErrorLog | undefined)?.restore();
          if (fixtures) {
            Reflect.deleteProperty(fixtures, 'leaseErrorLog');
          }
          document.querySelector<HTMLElement>('.advanced-debug-mode-cpu-profile')?.closest('.modal-container')?.querySelector<HTMLElement>('.modal-bg')?.click();
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({});
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        }
      });
      rmSync(folder, { force: true, recursive: true });
    }
  });
});
