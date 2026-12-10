import {
  existsSync,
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

interface TrailRecord {
  readonly event?: string;
  readonly heapLimitBytes: number;
}

const SAMPLES_TIMEOUT_IN_MILLISECONDS = 20_000;
const SNAPSHOT_TIMEOUT_IN_MILLISECONDS = 100_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 180_000;
const MINIMUM_SAMPLE_COUNT = 3;
const PROBE_ID = 'advanced-debug-mode-allocation-probe';

// The repo namespace as these tests use it: probes keep their values in its `testFixtures` record (G253).
interface TestFixturesNamespace {
  readonly testFixtures?: Record<string, unknown>;
}

// What only the real renderer can show: that `v8.getHeapStatistics()` and `v8.writeHeapSnapshot()` reached through the
// facade's guarded `require()` work in Obsidian, that the status bar shows the heap, and that the trail and the snapshot
// land in the diagnostics folder. The harness's Obsidian runs on this machine, so the folder is read from Node.
describe('Memory monitor', () => {
  it('should show the heap, write the trail and take a heap snapshot on command', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = mkdtempSync(join(tmpdir(), 'adm-memory-it-'));
    const trailPath = join(folder, 'memory-trail.jsonl');

    function readTrail(): TrailRecord[] {
      return existsSync(trailPath) ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as TrailRecord) : [];
    }

    try {
      await evalInObsidian({
        async callback({ app, folder: diagnosticsFolder }): Promise<void> {
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            memoryDiagnosticsFolder: diagnosticsFolder,
            memorySampleIntervalInSeconds: 1,
            shouldMonitorMemory: true
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        },
        input: { folder }
      });

      const statusBarText = await pollInObsidian({
        poll: () => document.querySelector('.advanced-debug-mode-memory-status')?.textContent ?? '',
        timeoutInMilliseconds: SAMPLES_TIMEOUT_IN_MILLISECONDS,
        until: (text) => text !== '' && readTrail().length >= MINIMUM_SAMPLE_COUNT
      });

      await pollInObsidian({
        poll: () => true,
        start: ({ app }) => {
          app.commands.executeCommandById('advanced-debug-mode:take-heap-snapshot');
        },
        timeoutInMilliseconds: SNAPSHOT_TIMEOUT_IN_MILLISECONDS,
        // The trail names the snapshot only after `writeHeapSnapshot` has returned, so the file is complete by then.
        until: () => readTrail().some((record) => record.event?.startsWith('snapshot ') === true)
      });

      const trailRecords = readTrail();
      const snapshotName = readdirSync(folder).find((name) => name.endsWith('.heapsnapshot')) ?? '';

      expect(statusBarText).toMatch(/^Heap \d+ MB \/ \d+\.\d{2} GB \(\d+%\)$/);
      expect(trailRecords[0]?.event).toBe('start');
      expect(trailRecords.some((record) => record.event === undefined)).toBe(true);
      expect(trailRecords.every((record) => record.heapLimitBytes > 0)).toBe(true);
      expect(snapshotName).toMatch(/^heap-.*-manual\.heapsnapshot$/);
      expect(readFileSync(join(folder, snapshotName), 'utf-8').slice(0, 20)).toMatch(/^\{"snapshot":/);
    } finally {
      await evalInObsidian({
        async callback({ app }): Promise<void> {
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({});
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        }
      });
      rmSync(folder, { force: true, recursive: true });
    }
  });

  // What only the real renderer can show: that `webContents.debugger`, reached through `@electron/remote`, drives Chromium's
  // sampling heap profiler, and that the profile charges a plugin's allocations to it by the script URL Obsidian gives a
  // plugin. The probe is a real plugin whose function allocates and keeps the result, so the sample survives either way.
  it('should sample allocations and name the allocating plugin in the trail', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = mkdtempSync(join(tmpdir(), 'adm-allocations-it-'));
    const trailPath = join(folder, 'memory-trail.jsonl');

    function readTrail(): TrailRecord[] {
      return existsSync(trailPath) ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as TrailRecord) : [];
    }

    try {
      await evalInObsidian({
        async callback({ app, folder: diagnosticsFolder, probeId }): Promise<void> {
          const directory = `${app.vault.configDir}/plugins/${probeId}`;
          await app.vault.adapter.mkdir(directory);
          await app.vault.adapter.write(
            `${directory}/manifest.json`,
            JSON.stringify({
              author: 'test',
              description: 'Probe for the allocation sampler integration test.',
              id: probeId,
              minAppVersion: '0.0.0',
              name: 'Allocation probe',
              version: '1.0.0'
            })
          );
          await app.vault.adapter.write(
            `${directory}/main.js`,
            `const { Plugin } = require('obsidian');
module.exports = class extends Plugin { onload() {
  ((window.__advancedDebugMode ??= {}).testFixtures ??= {}).allocationProbe = () => {
    window.__advancedDebugMode.testFixtures.allocationProbeResult = Array.from({ length: 200 }, () => new Array(10000).fill(Math.random()));
  };
} };`
          );
          await app.plugins.loadManifests();
          await app.plugins.enablePlugin(probeId);

          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            memoryDiagnosticsFolder: diagnosticsFolder,
            memorySampleIntervalInSeconds: 1,
            shouldMonitorMemory: true,
            shouldSampleAllocations: true
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        },
        input: { folder, probeId: PROBE_ID }
      });

      await pollInObsidian({
        poll: ({ app }) => app.commands.findCommand('advanced-debug-mode:write-allocation-profile')?.checkCallback?.(true) ?? false,
        timeoutInMilliseconds: SAMPLES_TIMEOUT_IN_MILLISECONDS,
        until: (isActive) => isActive
      });

      await pollInObsidian({
        poll: () => true,
        start: ({ app }) => {
          const fixtures = (Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined)?.testFixtures ?? {};
          (fixtures['allocationProbe'] as () => void)();
          app.commands.executeCommandById('advanced-debug-mode:write-allocation-profile');
        },
        timeoutInMilliseconds: SNAPSHOT_TIMEOUT_IN_MILLISECONDS,
        until: () => readTrail().some((record) => record.event?.startsWith('allocations ') === true)
      });

      const allocationEvent = readTrail().find((record) => record.event?.startsWith('allocations ') === true)?.event ?? '';
      const profileName = readdirSync(folder).find((name) => name.endsWith('.heapprofile')) ?? '';

      expect(allocationEvent).toContain(`plugin:${PROBE_ID}`);
      expect(profileName).toMatch(/^allocations-.*-manual\.heapprofile$/);
      expect(readFileSync(join(folder, profileName), 'utf-8').slice(0, 9)).toBe('{"head":{');
    } finally {
      await evalInObsidian({
        async callback({ app, probeId }): Promise<void> {
          const fixtures = (Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined)?.testFixtures;
          if (fixtures) {
            Reflect.deleteProperty(fixtures, 'allocationProbe');
            Reflect.deleteProperty(fixtures, 'allocationProbeResult');
          }

          await app.plugins.disablePlugin(probeId);
          await app.vault.adapter.rmdir(`${app.vault.configDir}/plugins/${probeId}`, true);
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({});
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        },
        input: { probeId: PROBE_ID }
      });
      rmSync(folder, { force: true, recursive: true });
    }
  });
});
