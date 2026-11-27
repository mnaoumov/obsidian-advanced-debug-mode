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

// The unit tests drive a fake shaped like Obsidian's `Notice`. Only the real class proves that its constructor still
// calls `setAutoHide` after it writes the text, which is the seam the patch relies on to see every notice.
describe('Notice logging', () => {
  it('should log each notice and message change through the notices namespace, only while it is on', async () => {
    const result = await evalInObsidian({
      callback({ app }): NoticeLogResult {
        const NAMESPACE = 'advanced-debug-mode:notices';
        const originalNamespaces = window.DEBUG.get();
        // Reached through `Reflect` because the shared lint config allows only `console.warn` and `console.error`.
        const originalDebug: unknown = Reflect.get(console, 'debug');
        const calls: unknown[][] = [];
        Reflect.set(console, 'debug', (...callArguments: unknown[]): void => {
          calls.push(callArguments);
        });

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

        try {
          window.DEBUG.set([...originalNamespaces.filter((namespace) => !namespace.replace(/^-/, '').startsWith('advanced-debug-mode')), `-${NAMESPACE}`]);
          app.commands.executeCommandById('advanced-debug-mode:abort-shared-operation');
          const linesWhileOff = takeLines();

          window.DEBUG.enable(NAMESPACE);
          // A notice the plugin shows through its bundled `Notice` import.
          app.commands.executeCommandById('advanced-debug-mode:abort-shared-operation');
          const pluginNotice = calls.flat().find((argument): argument is Notice => typeof argument === 'object' && argument !== null && 'messageEl' in argument);
          if (!pluginNotice) {
            throw new Error('The logged notice was not passed to the logger.');
          }

          // The same class Obsidian's own code constructs, reached through the logged instance.
          const NoticeClass = pluginNotice.constructor as new (message: string) => Notice;
          const directNotice = new NoticeClass('Notice logger probe');
          directNotice.setMessage('Notice logger probe, changed');
          directNotice.hide();
          pluginNotice.hide();
          const linesWhileOn = takeLines();
          return { linesWhileOff, linesWhileOn };
        } finally {
          Reflect.set(console, 'debug', originalDebug);
          window.DEBUG.set(originalNamespaces);
        }
      }
    });

    expect(result.linesWhileOff).toEqual([]);
    expect(result.linesWhileOn[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \| Notice shown \| .+/);
    expect(result.linesWhileOn.slice(-2)).toEqual([
      expect.stringMatching(/ \| Notice shown \| Notice logger probe$/),
      expect.stringMatching(/ \| Notice message changed \| Notice logger probe, changed$/)
    ]);
  });
});
