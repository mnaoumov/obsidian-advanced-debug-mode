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
  describe,
  expect,
  it
} from 'vitest';

import { prepareLogsFolder } from '../test-helpers/logs-folder.test.helper.ts';

interface TrailRecord {
  readonly activity: string;
  readonly event?: string;
  readonly heapLimitBytes: number;
  readonly vaultEvents: VaultEventCountsRecord;
}

interface VaultEventCountsRecord {
  readonly create: number;
  readonly delete: number;
  readonly metadataChanged: number;
  readonly modify: number;
  readonly rename: number;
}

const SAMPLES_TIMEOUT_IN_MILLISECONDS = 20_000;
const SNAPSHOT_TIMEOUT_IN_MILLISECONDS = 100_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 180_000;
const MINIMUM_SAMPLE_COUNT = 3;
const PROBE_ID = 'advanced-debug-mode-allocation-probe';
const SLOW_COMMAND_ID = 'advanced-debug-mode-it:slow-command';
const PROBE_FOLDER = 'advanced-debug-mode-memory-it';
const PROBE_FILE_COUNT = 3;
// 1.2 GB of numbers, over the 1 GB a snapshot may describe.
const HELD_ARRAY_COUNT = 150;
const HELD_ARRAY_LENGTH = 1_000_000;

// The repo namespace as these tests use it: probes keep their values in its `testFixtures` record (G253).
interface TestFixturesNamespace {
  readonly testFixtures?: Record<string, unknown>;
}

// What only the real renderer can show: that `v8.getHeapStatistics()` and `v8.writeHeapSnapshot()` reached through the
// facade's guarded `require()` work in Obsidian, that the status bar shows the heap, and that the trail and the snapshot
// land in the logs folder. The harness's Obsidian runs on this machine, so the folder is read from Node.
describe('Memory monitor', () => {
  it('should show the heap, write the trail and take a heap snapshot on command', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = await prepareLogsFolder();
    const trailPath = join(folder, 'memory', 'memory-trail.jsonl');

    function readTrail(): TrailRecord[] {
      return existsSync(trailPath) ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as TrailRecord) : [];
    }

    try {
      await evalInObsidian({
        async callback({ app }): Promise<void> {
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            memorySampleIntervalInSeconds: 1,
            shouldMonitorMemory: true
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        }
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
      const snapshotName = readdirSync(join(folder, 'memory')).find((name) => name.endsWith('.heapsnapshot')) ?? '';

      expect(statusBarText).toMatch(/^Heap \d+ MB \/ \d+\.\d{2} GB \(\d+%\)$/);
      expect(trailRecords[0]?.event).toBe('start');
      expect(trailRecords.some((record) => record.event === undefined)).toBe(true);
      expect(trailRecords.every((record) => record.heapLimitBytes > 0)).toBe(true);
      expect(snapshotName).toMatch(/^heap-.*-manual\.heapsnapshot$/);
      expect(readFileSync(join(folder, 'memory', snapshotName), 'utf-8').slice(0, 20)).toMatch(/^\{"snapshot":/);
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

  // What only the real renderer can show: that the collection before a snapshot really frees the heap, so garbage does not
  // count against the limit, while a heap that is held past it is refused. A snapshot of one could end the renderer.
  it('should refuse a snapshot of a heap past the limit, and take it once that heap is garbage', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = await prepareLogsFolder();
    const trailPath = join(folder, 'memory', 'memory-trail.jsonl');

    function readEvents(): string[] {
      return existsSync(trailPath) ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => (JSON.parse(line) as TrailRecord).event ?? '') : [];
    }

    try {
      await evalInObsidian({
        async callback({ app, arrayCount, arrayLength }): Promise<void> {
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({ shouldMonitorMemory: true });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');

          const namespace = Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined;
          const heldHeap = Array.from({ length: arrayCount }, () => Array.from({ length: arrayLength }, () => 0.5));
          Reflect.set(window, '__advancedDebugMode', { ...namespace, testFixtures: { ...namespace?.testFixtures, heldHeap } });
          app.commands.executeCommandById('advanced-debug-mode:take-heap-snapshot');
        },
        input: { arrayCount: HELD_ARRAY_COUNT, arrayLength: HELD_ARRAY_LENGTH }
      });
      await pollInObsidian({
        poll: () => true,
        timeoutInMilliseconds: SAMPLES_TIMEOUT_IN_MILLISECONDS,
        until: () => readEvents().some(($event) => $event.startsWith('snapshot skipped: '))
      });
      expect(readEvents().find(($event) => $event.startsWith('snapshot skipped: '))).toMatch(/the heap holds 1\.\d{2} GB/);
      expect(readdirSync(join(folder, 'memory')).filter((name) => name.endsWith('.heapsnapshot'))).toEqual([]);

      await pollInObsidian({
        poll: () => true,
        start: ({ app }) => {
          const fixtures = (Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined)?.testFixtures;
          if (fixtures) {
            Reflect.deleteProperty(fixtures, 'heldHeap');
          }
          app.commands.executeCommandById('advanced-debug-mode:take-heap-snapshot');
        },
        timeoutInMilliseconds: SNAPSHOT_TIMEOUT_IN_MILLISECONDS,
        until: () => readEvents().some(($event) => $event.endsWith('.heapsnapshot'))
      });
      expect(readEvents().filter(($event) => $event.startsWith('snapshot skipped: '))).toHaveLength(1);
    } finally {
      await evalInObsidian({
        async callback({ app }): Promise<void> {
          const fixtures = (Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined)?.testFixtures;
          if (fixtures) {
            Reflect.deleteProperty(fixtures, 'heldHeap');
          }

          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({});
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        }
      });
      rmSync(folder, { force: true, recursive: true });
    }
  });

  // What only the real app can show: that Obsidian's own `executeCommand` runs a command through the stand-in the monitor
  // hands it, so an async command reads as running until its promise settles, and that the real vault events reach the
  // counters.
  it('should say whether the last command still runs, and count the vault events per sample', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = await prepareLogsFolder();
    const trailPath = join(folder, 'memory', 'memory-trail.jsonl');

    function readTrail(): TrailRecord[] {
      return existsSync(trailPath) ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as TrailRecord) : [];
    }

    try {
      await evalInObsidian({
        async callback({ app, commandId }): Promise<void> {
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            memorySampleIntervalInSeconds: 1,
            shouldMonitorMemory: true
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
          app.commands.addCommand({
            async callback(): Promise<void> {
              await sleep(3000);
            },
            id: commandId,
            name: 'Slow command'
          });
        },
        input: { commandId: SLOW_COMMAND_ID }
      });

      await pollInObsidian({
        input: { commandId: SLOW_COMMAND_ID, fileCount: PROBE_FILE_COUNT, probeFolder: PROBE_FOLDER },
        poll: () => true,
        start: async ({ app, commandId, fileCount, probeFolder }) => {
          app.commands.executeCommandById(commandId);
          await app.vault.createFolder(probeFolder);
          for (let index = 0; index < fileCount; index++) {
            await app.vault.create(`${probeFolder}/note-${String(index)}.md`, 'probe');
          }

          const probe = app.vault.getAbstractFileByPath(probeFolder);
          if (probe) {
            await app.vault.delete(probe, true);
          }
        },
        timeoutInMilliseconds: SAMPLES_TIMEOUT_IN_MILLISECONDS,
        until: () => readTrail().some((record) => record.activity.includes(' ended '))
      });

      const records = readTrail();
      const createdCount = records.reduce((total, record) => total + record.vaultEvents.create, 0);
      const deletedCount = records.reduce((total, record) => total + record.vaultEvents.delete, 0);
      const endedActivity = records.find((record) => record.activity.includes(' ended '))?.activity ?? '';

      expect(records.some((record) => record.activity.startsWith(`command ${SLOW_COMMAND_ID} running `))).toBe(true);
      expect(endedActivity.startsWith(`command ${SLOW_COMMAND_ID} ended `)).toBe(true);
      expect(endedActivity).toMatch(/\(ran [34]s\)$/);
      // The folder and its notes.
      expect(createdCount).toBeGreaterThanOrEqual(PROBE_FILE_COUNT + 1);
      expect(deletedCount).toBeGreaterThanOrEqual(1);
    } finally {
      await evalInObsidian({
        async callback({ app, commandId, probeFolder }): Promise<void> {
          app.commands.removeCommand(commandId);
          const probe = app.vault.getAbstractFileByPath(probeFolder);
          if (probe) {
            await app.vault.delete(probe, true);
          }

          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({});
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        },
        input: { commandId: SLOW_COMMAND_ID, probeFolder: PROBE_FOLDER }
      });
      rmSync(folder, { force: true, recursive: true });
    }
  });

  // What only the real renderer can show: that `webContents.debugger`, reached through `@electron/remote`, drives Chromium's
  // sampling heap profiler, and that the profile charges a plugin's allocations to it by the script URL Obsidian gives a
  // plugin. The probe is a real plugin whose function allocates and keeps the result, so the sample survives either way.
  it('should sample allocations and name the allocating plugin in the trail', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = await prepareLogsFolder();
    const trailPath = join(folder, 'memory', 'memory-trail.jsonl');

    function readTrail(): TrailRecord[] {
      return existsSync(trailPath) ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as TrailRecord) : [];
    }

    try {
      await evalInObsidian({
        async callback({ app, probeId }): Promise<void> {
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
            memorySampleIntervalInSeconds: 1,
            shouldMonitorMemory: true,
            shouldSampleAllocations: true
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
        },
        input: { probeId: PROBE_ID }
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
      const profileName = readdirSync(join(folder, 'memory')).find((name) => name.endsWith('.heapprofile')) ?? '';

      expect(allocationEvent).toContain(`plugin:${PROBE_ID}`);
      expect(profileName).toMatch(/^allocations-.*-manual\.heapprofile$/);
      expect(readFileSync(join(folder, 'memory', profileName), 'utf-8').slice(0, 9)).toBe('{"head":{');

      // The probe allocated most of the window, so a notice names it with a Disable button; nothing is disabled until it is pressed.
      const culpritNotice = await pollInObsidian({
        poll: () => {
          const notice = [...document.querySelectorAll<HTMLElement>('.notice')].find((el) => el.textContent.includes('Allocation probe allocated'));
          return notice ? { buttonText: notice.querySelector('button')?.textContent ?? '', text: notice.textContent } : null;
        },
        timeoutInMilliseconds: SAMPLES_TIMEOUT_IN_MILLISECONDS,
        until: (result) => result !== null
      });
      expect(culpritNotice?.text).toMatch(/Allocation probe allocated \d+% \(.+\) of the memory sampled over the last \d+ min\./);
      expect(culpritNotice?.buttonText).toBe('Disable Allocation probe');

      const enabledBeforeAndAfter = await evalInObsidian({
        async callback({ app, probeId }): Promise<boolean[]> {
          const wasLoaded = app.plugins.getPlugin(probeId) !== null;
          const notice = [...document.querySelectorAll<HTMLElement>('.notice')].find((el) => el.textContent.includes('Allocation probe allocated'));
          notice?.querySelector('button')?.click();
          for (let attempt = 0; attempt < 50 && app.plugins.getPlugin(probeId) !== null; attempt++) {
            await sleep(100);
          }
          const isLoaded = app.plugins.getPlugin(probeId) !== null;
          for (const el of document.querySelectorAll<HTMLElement>('.notice')) {
            el.remove();
          }
          return [wasLoaded, isLoaded];
        },
        input: { probeId: PROBE_ID }
      });
      expect(enabledBeforeAndAfter).toEqual([true, false]);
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
