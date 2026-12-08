import type { DebugController } from '@mnaoumov/typescript-lib/debug-controller';
import type { Notice } from 'obsidian';

import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

declare global {
  interface Window {
    /**
     * The debug controller `@mnaoumov/typescript-lib` exposes for the DevTools console.
     */
    readonly DEBUG: DebugController;
  }
}

interface NoticeLogResult {
  readonly linesWhileOff: string[];
  readonly linesWhileOn: string[];
}

const TIME_PATTERN = String.raw`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}`;

// The unit tests drive a fake shaped like Obsidian's `Notice`. Only the real class proves that its constructor still
// calls `setAutoHide` after it writes the text, which is the seam the patch relies on to see every notice, and only the
// real app names its scripts the way the source detection reads them.
// The repo namespace as these tests use it: probes keep their values in its `testFixtures` record.
interface TestFixturesNamespace {
  readonly testFixtures?: Record<string, unknown>;
}

describe('Notice logging', () => {
  it('should log each notice and message change with its source, through the notices namespace, only while it is on', async () => {
    const result = await evalInObsidian({
      async callback({ app }): Promise<NoticeLogResult> {
        const NAMESPACE = 'advanced-debug-mode:notices';
        const probeId = 'advanced-debug-mode-notice-source-probe';
        const failingProbeId = 'advanced-debug-mode-notice-source-failing-probe';
        const probeShowNoticeKey = 'noticeSourceProbeShowNotice';
        // Test probes live in the repo namespace's `testFixtures` record, never as top-level globals (G253).
        function getTestFixtures(): Record<string, unknown> {
          return (Reflect.get(window, '__advancedDebugMode') as TestFixturesNamespace | undefined)?.testFixtures ?? {};
        }
        const originalNamespaces = window.DEBUG.get();
        // Reached through `Reflect` because the shared lint config allows only `console.warn` and `console.error`.
        const originalDebug: unknown = Reflect.get(console, 'debug');
        const originalError: unknown = Reflect.get(console, 'error');
        const calls: unknown[][] = [];

        function takeLines(): string[] {
          const lines = calls
            .filter((callArguments) => typeof callArguments[0] === 'string' && callArguments[0].includes(NAMESPACE))
            // Drop the format string, the `debug` library's color arguments and the logger stack-trace label.
            .map((callArguments) =>
              callArguments
                .slice(1)
                .filter((argument): argument is string => typeof argument === 'string' && !argument.startsWith('color:') && !argument.includes('stack trace'))
                .join(' | ')
            );
          calls.length = 0;
          return lines;
        }

        async function writeProbe(id: string, onloadBody: string): Promise<void> {
          const directory = `${app.vault.configDir}/plugins/${id}`;
          await app.vault.adapter.mkdir(directory);
          await app.vault.adapter.write(
            `${directory}/manifest.json`,
            JSON.stringify({
              author: 'test',
              description: 'Probe for the notice logger integration test.',
              id,
              minAppVersion: '0.0.0',
              name: `Notice source probe ${id === probeId ? 'A' : 'B'}`,
              version: '1.0.0'
            })
          );
          await app.vault.adapter.write(
            `${directory}/main.js`,
            `const { Notice, Plugin } = require('obsidian');
module.exports = class extends Plugin { onload() { ${onloadBody} } };`
          );
        }

        await writeProbe(probeId, `((window.__advancedDebugMode ??= {}).testFixtures ??= {})['${probeShowNoticeKey}'] = (text) => new Notice(text);`);
        await writeProbe(failingProbeId, 'throw new Error(\'Notice source probe failure\');');
        await app.plugins.loadManifests();
        await app.plugins.enablePlugin(probeId);

        try {
          Reflect.set(console, 'debug', (...callArguments: unknown[]): void => {
            calls.push(callArguments);
          });

          window.DEBUG.set([...originalNamespaces.filter((namespace) => !namespace.replace(/^-/, '').startsWith('advanced-debug-mode')), `-${NAMESPACE}`]);
          app.commands.executeCommandById('advanced-debug-mode:abort-shared-operation');
          const linesWhileOff = takeLines();

          window.DEBUG.enable(NAMESPACE);
          // A notice this plugin shows through its bundled `Notice` import.
          app.commands.executeCommandById('advanced-debug-mode:abort-shared-operation');
          const pluginNotice = calls.flat().find((argument): argument is Notice => typeof argument === 'object' && argument !== null && 'messageEl' in argument);
          if (!pluginNotice) {
            throw new Error('The logged notice was not passed to the logger.');
          }

          // A notice another plugin shows.
          const showProbeNotice = getTestFixtures()[probeShowNoticeKey] as (text: string) => Notice;
          const probeNotice = showProbeNotice('Notice source probe');

          // A notice Obsidian's own code shows: its "Failed to load plugin" notice. Obsidian also logs the failure.
          Reflect.set(console, 'error', (): void => {
            // Expected failure of the failing probe.
          });
          await app.plugins.enablePlugin(failingProbeId);
          Reflect.set(console, 'error', originalError);

          // The same class Obsidian's own code constructs, reached through the logged instance, from this evaluated code,
          // which no script pattern names.
          const NoticeClass = pluginNotice.constructor as new (message: string) => Notice;
          const directNotice = new NoticeClass('Notice logger probe');
          directNotice.setMessage('Notice logger probe, changed');

          for (const notice of [directNotice, probeNotice, pluginNotice]) {
            notice.hide();
          }
          for (const el of document.querySelectorAll('.notice')) {
            el.remove();
          }
          const linesWhileOn = takeLines();
          return { linesWhileOff, linesWhileOn };
        } finally {
          Reflect.set(console, 'debug', originalDebug);
          Reflect.set(console, 'error', originalError);
          window.DEBUG.set(originalNamespaces);
          Reflect.deleteProperty(getTestFixtures(), probeShowNoticeKey);
          for (const id of [probeId, failingProbeId]) {
            await app.plugins.disablePlugin(id);
            await app.vault.adapter.rmdir(`${app.vault.configDir}/plugins/${id}`, true);
          }
          await app.plugins.loadManifests();
        }
      }
    });

    expect(result.linesWhileOff).toEqual([]);
    expect(result.linesWhileOn).toEqual([
      expect.stringMatching(new RegExp(String.raw`${TIME_PATTERN} \| Notice shown \| Advanced Debug Mode \(advanced-debug-mode\) \| .+`)),
      expect.stringMatching(
        new RegExp(String.raw`${TIME_PATTERN} \| Notice shown \| Notice source probe A \(advanced-debug-mode-notice-source-probe\) \| Notice source probe$`)
      ),
      expect.stringMatching(new RegExp(String.raw`${TIME_PATTERN} \| Notice shown \| Obsidian \| .*advanced-debug-mode-notice-source-failing-probe`)),
      expect.stringMatching(new RegExp(String.raw`${TIME_PATTERN} \| Notice shown \| unknown \| Notice logger probe$`)),
      expect.stringMatching(new RegExp(String.raw`${TIME_PATTERN} \| Notice message changed \| unknown \| Notice logger probe, changed$`))
    ]);
  });
});
