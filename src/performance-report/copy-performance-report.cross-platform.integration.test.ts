import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

interface CopiedText {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The fake clipboard writes the copied text here.
  text: null | string;
}

interface CopyResult {
  readonly report: string;
  readonly vaultName: string;
}

// The unit tests drive fakes of every component the command reads. Only the real app proves the command is registered
// under its id, that `obsidian-lib`'s environment reader works on this platform, and that the components it reads are the
// ones the plugin wires up. The clipboard is replaced for the run, because the OS clipboard needs a focused window,
// which a test run does not guarantee, and the command's own write goes through `activeWindow.navigator.clipboard`.
describe('Copy performance report', () => {
  it('should copy one text block with every section and no vault name', async () => {
    const result = await evalInObsidian({
      async callback({ app }): Promise<CopyResult> {
        const TIMEOUT_IN_MILLISECONDS = 10_000;
        // `navigator.clipboard` cannot be redefined in the renderer, so the fake goes on the clipboard object itself.
        const { clipboard } = activeWindow.navigator;
        const copied: CopiedText = { text: null };
        Object.defineProperty(clipboard, 'writeText', {
          configurable: true,
          // Obsidian's global `sleep`: the callback runs in the renderer, so it can import nothing.
          value(text: string): Promise<void> {
            copied.text = text;
            return sleep(0);
          }
        });

        try {
          if (!app.commands.executeCommandById('advanced-debug-mode:copy-performance-report')) {
            throw new Error('The command is not registered.');
          }
          const start = Date.now();
          while (copied.text === null) {
            if (Date.now() - start > TIMEOUT_IN_MILLISECONDS) {
              throw new Error('The report was not copied.');
            }
            await sleep(50);
          }
        } finally {
          // The own property shadows the prototype's method; deleting it puts the real one back.
          Reflect.deleteProperty(clipboard, 'writeText');
        }

        return { report: copied.text, vaultName: app.vault.getName() };
      }
    });

    expect(result.report).toMatch(/^Performance report \(Advanced Debug Mode\)\nGenerated: \d{4}-\d{2}-\d{2}T/);
    expect(result.report).toContain('\n\nEnvironment\n- Plugin: `advanced-debug-mode` ');
    expect(result.report).toContain('\n- Obsidian: ');
    expect(result.report).toContain('\n\nStartup\n');
    expect(result.report).toContain('\n\nFreezes\n');
    expect(result.report).toContain('\n\nMemory\n- ');
    expect(result.report).not.toContain(result.vaultName);
  });
});
