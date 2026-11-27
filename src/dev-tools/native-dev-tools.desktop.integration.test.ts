import {
  evalInObsidian,
  pollInObsidian
} from 'obsidian-integration-testing';
import {
  afterAll,
  describe,
  expect,
  it
} from 'vitest';

interface DevToolsFrontend {
  readonly executeJavaScript: (code: string) => Promise<unknown>;
}

interface DevToolsState {
  readonly isOpened: boolean;
  readonly selectedTabIds: readonly string[];
}

// The closures below run inside Obsidian, so they cannot import a helper; these types are erased before they are sent.
interface Electron {
  readonly remote: ElectronRemote;
}

interface ElectronRemote {
  readonly getCurrentWebContents: () => WebContents;
}

interface WebContents {
  readonly closeDevTools: () => void;
  readonly devToolsWebContents: DevToolsFrontend | null;
  readonly isDevToolsOpened: () => boolean;
}

const PLUGIN_ID = 'advanced-debug-mode';
const TEST_TIMEOUT_IN_MILLISECONDS = 120_000;
const POLL_TIMEOUT_IN_MILLISECONDS = 30_000;

// What only the real renderer can show: that `electron.remote` is on Obsidian's window, that DevTools opens when the
// plugin loads, that `DevToolsAPI.showPanel` selects the panel, even when DevTools was closed a moment before, and that
// unload closes it. The selected tab is read from the DevTools frontend's own DOM, through its shadow roots.
describe('Native DevTools', () => {
  afterAll(async () => {
    await evalInObsidian({
      async callback({ app, pluginId }): Promise<void> {
        await app.plugins.getPlugin(pluginId)?.saveData({});
        await app.plugins.disablePlugin(pluginId);
        await app.plugins.enablePlugin(pluginId);
        (Reflect.get(window, 'electron') as Electron).remote.getCurrentWebContents().closeDevTools();
      },
      input: { pluginId: PLUGIN_ID }
    });
  });

  it('should open on the chosen panel on load, switch panels on command and close on unload', { timeout: TEST_TIMEOUT_IN_MILLISECONDS }, async () => {
    await evalInObsidian({
      async callback({ app, pluginId }): Promise<void> {
        await app.plugins.getPlugin(pluginId)?.saveData({
          devToolsPanel: 'Memory',
          shouldCloseDevToolsOnUnload: true,
          shouldOpenDevToolsOnLoad: true
        });
        await app.plugins.disablePlugin(pluginId);
        await app.plugins.enablePlugin(pluginId);
      },
      input: { pluginId: PLUGIN_ID }
    });

    const onLoadState = await pollDevToolsState((state) => state.selectedTabIds.includes('tab-heap-profiler'));

    await evalInObsidian({
      callback({ app, pluginId }): void {
        app.commands.executeCommandById(`${pluginId}:open-dev-tools-on-network`);
      },
      input: { pluginId: PLUGIN_ID }
    });
    const commandState = await pollDevToolsState((state) => state.selectedTabIds.includes('tab-network'));

    await evalInObsidian({
      async callback({ app, pluginId }): Promise<void> {
        await app.plugins.disablePlugin(pluginId);
      },
      input: { pluginId: PLUGIN_ID }
    });
    const unloadState = await pollDevToolsState((state) => !state.isOpened);

    expect(onLoadState.isOpened).toBe(true);
    expect(commandState.selectedTabIds).toContain('tab-network');
    expect(unloadState.isOpened).toBe(false);
  });
});

async function pollDevToolsState(isDone: (state: DevToolsState) => boolean): Promise<DevToolsState> {
  return await pollInObsidian({
    async poll(): Promise<DevToolsState> {
      const webContents = (Reflect.get(window, 'electron') as Electron).remote.getCurrentWebContents();
      if (!webContents.isDevToolsOpened() || !webContents.devToolsWebContents) {
        return { isOpened: false, selectedTabIds: [] };
      }

      const selectedTabIds = await webContents.devToolsWebContents.executeJavaScript(`(() => {
        const ids = [];
        const walk = (root) => {
          for (const element of root.querySelectorAll('*')) {
            if (element.getAttribute('role') === 'tab' && element.getAttribute('aria-selected') === 'true') {
              ids.push(element.id);
            }
            if (element.shadowRoot) {
              walk(element.shadowRoot);
            }
          }
        };
        walk(document);
        return ids;
      })()`) as string[];
      return { isOpened: true, selectedTabIds };
    },
    timeoutInMilliseconds: POLL_TIMEOUT_IN_MILLISECONDS,
    until: isDone
  });
}
