import type { DebugController } from '@mnaoumov/typescript-lib/debug-controller';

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

interface ToggleResult {
  readonly itemTexts: string[];
  readonly namespacesAfterFirstPick: string[];
  readonly namespacesAfterSecondPick: string[];
  readonly namespacesBeforeFirstPick: string[];
}

// The unit tests drive the picker through a mocked `selectItem`. Only a real Obsidian proves the command is registered,
// that its fuzzy picker lists the installed plugins with their state, and that choosing one changes the same
// `window.DEBUG` every plugin's `debug` loggers read.
describe('Toggle debug messages for a plugin', () => {
  it('should turn the chosen plugin\'s namespaces on, then off again', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib }): Promise<ToggleResult> {
        const PLUGIN_ID = 'advanced-debug-mode';
        const PICKER_SELECTOR = '.modal-container.select-item-modal';
        const QUERY = `(${PLUGIN_ID})`;
        const originalNamespaces = window.DEBUG.get();

        // Every query is scoped to the picker this pick opened. A document-wide `.prompt` query also matches any other
        // prompt still in the DOM, such as one a previous pick or suite left closing, and the first match is the oldest,
        // so the query could go into that one while the new picker kept listing every plugin.
        function findOpenedPickerEl(existingPickerEls: ReadonlySet<Element>): Element | null {
          return [...document.querySelectorAll(PICKER_SELECTOR)].find((el) => !existingPickerEls.has(el) && !el.hasClass('is-closing')) ?? null;
        }

        async function pick(): Promise<string[]> {
          const existingPickerEls = new Set(document.querySelectorAll(PICKER_SELECTOR));
          app.commands.executeCommandById(`${PLUGIN_ID}:toggle-plugin-debug-messages`);
          await lib.waitUntil({
            message: 'the plugin picker to open',
            predicate: () => findOpenedPickerEl(existingPickerEls)?.querySelector('.prompt-input') instanceof HTMLInputElement
          });
          const pickerEl = findOpenedPickerEl(existingPickerEls);
          const inputEl = pickerEl?.querySelector<HTMLInputElement>('.prompt-input');
          if (!pickerEl || !inputEl) {
            throw new Error('The plugin picker has no input.');
          }

          inputEl.focus();
          await lib.waitUntil({
            message: 'the picker to narrow to one plugin',
            predicate: () => {
              if (pickerEl.querySelectorAll('.suggestion-item').length === 1) {
                return true;
              }

              // Obsidian filters from the input's own `input` handler, synchronously. Typing again on each poll
              // recovers from anything that rendered the full list over the query, such as a late re-render.
              inputEl.value = QUERY;
              inputEl.dispatchEvent(new Event('input'));
              return pickerEl.querySelectorAll('.suggestion-item').length === 1;
            }
          });
          const itemTexts = [...pickerEl.querySelectorAll('.suggestion-item')].map((el) => el.textContent);
          await lib.pressKey({ key: 'Enter' });
          await lib.waitUntil({
            message: 'the plugin picker to close',
            predicate: () => !pickerEl.isConnected || pickerEl.hasClass('is-closing')
          });
          return itemTexts;
        }

        try {
          // Other suites leave library namespaces such as `typescript-lib` on, so only this plugin's own are cleared.
          window.DEBUG.set(originalNamespaces.filter((namespace) => !namespace.replace(/^-/, '').startsWith(PLUGIN_ID)));
          const namespacesBeforeFirstPick = window.DEBUG.get();
          const itemTexts = await pick();
          const namespacesAfterFirstPick = window.DEBUG.get();
          await pick();
          const namespacesAfterSecondPick = window.DEBUG.get();
          return { itemTexts, namespacesAfterFirstPick, namespacesAfterSecondPick, namespacesBeforeFirstPick };
        } finally {
          window.DEBUG.set(originalNamespaces);
        }
      }
    });

    expect(result.itemTexts).toEqual(['Off: Advanced Debug Mode (advanced-debug-mode)']);
    expect(result.namespacesAfterFirstPick).toEqual([...result.namespacesBeforeFirstPick, 'advanced-debug-mode', 'advanced-debug-mode:*']);
    expect(result.namespacesAfterSecondPick).toEqual(result.namespacesBeforeFirstPick);
  });
});
