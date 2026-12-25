import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

import { prepareLogsFolder } from '../test-helpers/logs-folder.test.helper.ts';

interface HealthFile {
  readonly heap: HealthHeap | null;
  readonly heartbeatAgeInMilliseconds: number;
  readonly stallFile: null | string;
  readonly stuck: boolean;
  readonly time: string;
}

interface HealthHeap {
  readonly usedHeapBytes: number;
}

interface StallFile {
  readonly captureIndex: number;
  readonly culprit: StallSource;
  readonly error: null | string;
  readonly frames: readonly StallFrame[];
  readonly stalledForInMilliseconds: number;
}

interface StallFrame {
  readonly functionName: string;
  readonly url: string;
}

interface StallSource {
  readonly kind: string;
  readonly pluginId?: string;
}

interface TrailLine {
  readonly entryType?: string;
  readonly event?: string;
}

const PROBE_ID = 'advanced-debug-mode-stall-probe';
const PROBE_BUSY_IN_MILLISECONDS = 40_000;
const STALL_THRESHOLD_IN_SECONDS = 10;
const TEST_TIMEOUT_IN_MILLISECONDS = 150_000;
const POLL_INTERVAL_IN_MILLISECONDS = 500;

// What only the real app can show: that the watchdog installed in Electron's main process keeps running while a plugin
// blocks the renderer for good, that `Debugger.pause` interrupts the busy loop, and that the captured stack names the
// plugin from Obsidian's own script URL for it. The probe blocks for 40 s, so with a 10 s threshold the same stack is
// captured again and again, and the heartbeat's return writes the `stall ended` line.
describe('Stall capture', () => {
  it('should capture the stack of a plugin that blocks the renderer', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    const folder = await prepareLogsFolder();
    const trailPath = join(folder, 'memory', 'memory-trail.jsonl');
    const healthPath = join(folder, 'health.json');
    const healthFiles: HealthFile[] = [];

    // What a watchdog outside Obsidian does: reads the file on a timer, with no call into the app.
    function readHealth(): void {
      const health = JSON.parse(readFileSync(healthPath, 'utf-8')) as HealthFile;
      if (healthFiles.at(-1)?.time !== health.time) {
        healthFiles.push(health);
      }
    }

    function readStallFiles(): StallFile[] {
      const stallFolder = join(folder, 'freezes');
      return readdirSync(stallFolder).filter((name) => name.startsWith('stall-')).sort().map((name) => JSON.parse(readFileSync(join(stallFolder, name), 'utf-8')) as StallFile);
    }

    function readTrail(): TrailLine[] {
      return existsSync(trailPath) ? readFileSync(trailPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as TrailLine) : [];
    }

    try {
      await evalInObsidian({
        async callback({ app, probeBusyInMilliseconds, probeId, thresholdInSeconds }): Promise<void> {
          const probeDirectory = `${app.vault.configDir}/plugins/${probeId}`;
          await app.vault.adapter.mkdir(probeDirectory);
          await app.vault.adapter.write(
            `${probeDirectory}/manifest.json`,
            JSON.stringify({ author: 'test', description: 'Probe for the stall capture integration test.', id: probeId, minAppVersion: '0.0.0', name: 'Stall probe', version: '1.0.0' })
          );
          await app.vault.adapter.write(
            `${probeDirectory}/main.js`,
            `const { Plugin } = require('obsidian');
function stallProbeBusyWait() { const end = performance.now() + ${String(probeBusyInMilliseconds)}; while (performance.now() < end) {} }
module.exports = class extends Plugin { onload() { window.setTimeout(stallProbeBusyWait, 1000); } };`
          );
          await app.plugins.loadManifests();
          await app.plugins.getPlugin('advanced-debug-mode')?.saveData({
            shouldCaptureStalls: true,
            stallThresholdInSeconds: thresholdInSeconds
          });
          await app.plugins.disablePlugin('advanced-debug-mode');
          await app.plugins.enablePlugin('advanced-debug-mode');
          // The watchdog is installed asynchronously after the load; give it a heartbeat or two.
          await new Promise((resolve) => {
            window.setTimeout(resolve, 2000);
          });
          await app.plugins.enablePlugin(probeId);
        },
        input: { probeBusyInMilliseconds: PROBE_BUSY_IN_MILLISECONDS, probeId: PROBE_ID, thresholdInSeconds: STALL_THRESHOLD_IN_SECONDS }
      });

      // Polled from Node.js: the renderer is blocked, so nothing can be asked of it until the probe lets go.
      const deadline = Date.now() + PROBE_BUSY_IN_MILLISECONDS + 30_000;
      while (Date.now() < deadline && readTrail().every((line) => line.entryType !== 'stall-ended')) {
        readHealth();
        await delay(POLL_INTERVAL_IN_MILLISECONDS);
      }

      const stallFiles = readStallFiles();
      expect(stallFiles.length).toBeGreaterThanOrEqual(3);
      for (const stallFile of stallFiles) {
        expect(stallFile.error).toBeNull();
        expect(stallFile.culprit).toEqual({ kind: 'plugin', pluginId: PROBE_ID });
        expect(stallFile.frames[0]?.functionName).toBe('stallProbeBusyWait');
        // The Debugger domain names a plugin script by its `//# sourceURL`, `plugin:<id>`, where a CPU profile has the
        // protocol loader's `app://obsidian.md/_plugin/...?id=<id>` (measured on 2026-12-21).
        expect(stallFile.frames[0]?.url).toBe(`plugin:${PROBE_ID}`);
      }
      expect(stallFiles.map((stallFile) => stallFile.captureIndex)).toEqual(stallFiles.map((_stallFile, index) => index + 1));
      expect(stallFiles[0]?.stalledForInMilliseconds).toBeGreaterThanOrEqual(STALL_THRESHOLD_IN_SECONDS * 1000);

      const trail = readTrail();
      expect(trail.filter((line) => line.entryType === 'stall')).toHaveLength(stallFiles.length);
      expect(trail.find((line) => line.entryType === 'stall')?.event).toContain(`running plugin ${PROBE_ID} at stallProbeBusyWait`);
      expect(trail.at(-1)?.entryType).toBe('stall-ended');

      const stuckHealthFiles = healthFiles.filter((health) => health.stuck);
      // Rewritten while the renderer was blocked, about every 5 s for the 30 s past the threshold.
      expect(stuckHealthFiles.length).toBeGreaterThanOrEqual(4);
      expect(stuckHealthFiles.every((health) => health.heartbeatAgeInMilliseconds >= STALL_THRESHOLD_IN_SECONDS * 1000)).toBe(true);
      expect(stuckHealthFiles.at(-1)?.stallFile).toMatch(/^freezes\/stall-.+\.json$/);
      expect(existsSync(join(folder, stuckHealthFiles.at(-1)?.stallFile ?? ''))).toBe(true);
      expect(stuckHealthFiles.at(-1)?.heap?.usedHeapBytes).toBeGreaterThan(0);

      await delay(POLL_INTERVAL_IN_MILLISECONDS);
      readHealth();
      expect(healthFiles.at(-1)).toMatchObject({ stallFile: null, stuck: false });
    } finally {
      await evalInObsidian({
        async callback({ app, probeId }): Promise<void> {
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
