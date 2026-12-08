import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

interface LoadTimeResult {
  readonly elapsedInMilliseconds: number;
  readonly firstEnabledPluginId: string | undefined;
  readonly isModalClosed: boolean;
  readonly modalText: string;
  readonly probeRow: string[];
}

// Far above what loading the probe costs on a busy machine (692 ms measured once for a 300 ms onload), so the
// measured time can only reach it if the delay were counted.
const PROBE_DELAY_IN_MILLISECONDS = 3000;
const PROBE_ONLOAD_IN_MILLISECONDS = 300;
const PROBE_EVALUATION_IN_MILLISECONDS = 200;

// What only the real app can show: that the patch on `app.plugins.loadPlugin` times a real plugin's real `onload`, that
// the delay this plugin adds is not part of that time, that the time splits where Obsidian registers the plugin, between
// the evaluation of its `main.js` and its `onload`, and that the command shows it.
describe('Plugin load times', () => {
  it('should measure a plugin enabled while the measurement is on, without the delay added to it', async () => {
    const result = await evalInObsidian({
      async callback({ app }): Promise<LoadTimeResult> {
        // The callback runs in the app, so it cannot read the constants above; keep these in step with them.
        const probeDelayInMilliseconds = 3000;
        const probeOnloadInMilliseconds = 300;
        const probeEvaluationInMilliseconds = 200;
        const pluginId = 'advanced-debug-mode';
        const probeId = 'advanced-debug-mode-load-time-probe';
        const probeName = 'Load time probe';
        const probeDirectory = `${app.vault.configDir}/plugins/${probeId}`;

        await app.vault.adapter.mkdir(probeDirectory);
        await app.vault.adapter.write(
          `${probeDirectory}/manifest.json`,
          JSON.stringify({
            author: 'test',
            description: 'Probe for the plugin load times integration test.',
            id: probeId,
            minAppVersion: '0.0.0',
            name: probeName,
            version: '1.2.3'
          })
        );
        await app.vault.adapter.write(
          `${probeDirectory}/main.js`,
          `const { Plugin } = require('obsidian');
{ const end = performance.now() + ${String(probeEvaluationInMilliseconds)}; while (performance.now() < end) {} }
module.exports = class extends Plugin { onload() { const end = performance.now() + ${String(probeOnloadInMilliseconds)}; while (performance.now() < end) {} } };`
        );
        await app.plugins.loadManifests();

        try {
          await app.plugins.getPlugin(pluginId)?.saveData({
            pluginLoadDelaysInMilliseconds: { [probeId]: probeDelayInMilliseconds },
            shouldDelayPluginLoading: true,
            shouldMeasurePluginLoadTimes: true
          });
          await app.plugins.disablePlugin(pluginId);
          await app.plugins.enablePlugin(pluginId);

          const start = performance.now();
          await app.plugins.enablePlugin(probeId);
          const elapsedInMilliseconds = performance.now() - start;

          app.commands.executeCommandById(`${pluginId}:show-plugin-load-times`);
          const modalEl = document.querySelector('.advanced-debug-mode-plugin-load-times');
          const probeRowEl = [...(modalEl?.querySelectorAll('tr') ?? [])].find((row) => row.textContent.includes(probeName));
          const modalText = modalEl?.textContent ?? '';
          // A modal left open would cover the views the next suites click; a click on the dimmed background closes it.
          modalEl?.closest('.modal-container')?.querySelector<HTMLElement>('.modal-bg')?.click();
          await sleep(0);
          const isModalClosed = document.querySelector('.advanced-debug-mode-plugin-load-times') === null;

          return {
            elapsedInMilliseconds,
            firstEnabledPluginId: app.plugins.enabledPlugins.values().next().value,
            isModalClosed,
            modalText,
            probeRow: [...(probeRowEl?.querySelectorAll('td') ?? [])].map((cell) => cell.textContent)
          };
        } finally {
          await app.plugins.disablePlugin(probeId);
          await app.vault.adapter.rmdir(probeDirectory, true);
          await app.plugins.loadManifests();
          await app.plugins.getPlugin(pluginId)?.saveData({});
          await app.plugins.disablePlugin(pluginId);
          await app.plugins.enablePlugin(pluginId);
        }
      }
    });

    expect(result.firstEnabledPluginId).toBe('advanced-debug-mode');
    expect(result.isModalClosed).toBe(true);
    expect(result.elapsedInMilliseconds).toBeGreaterThanOrEqual(PROBE_DELAY_IN_MILLISECONDS + PROBE_EVALUATION_IN_MILLISECONDS + PROBE_ONLOAD_IN_MILLISECONDS);
    // Enabled after the startup, so the modal has no startup report, only the later load.
    expect(result.modalText).toContain('No startup was measured.');
    expect(result.modalText).toContain('Loaded since the startup');
    // Time, plugin, evaluation, onload, load time.
    expect(result.probeRow).toHaveLength(5);
    const [evaluationInMilliseconds, onloadInMilliseconds, measuredInMilliseconds] = result.probeRow.slice(2).map((cell) => Number.parseInt(cell, 10));
    expect(evaluationInMilliseconds).toBeGreaterThanOrEqual(PROBE_EVALUATION_IN_MILLISECONDS);
    expect(onloadInMilliseconds).toBeGreaterThanOrEqual(PROBE_ONLOAD_IN_MILLISECONDS);
    expect(measuredInMilliseconds).toBeGreaterThanOrEqual(PROBE_EVALUATION_IN_MILLISECONDS + PROBE_ONLOAD_IN_MILLISECONDS);
    expect(measuredInMilliseconds).toBeLessThan(PROBE_DELAY_IN_MILLISECONDS);
  });
});
