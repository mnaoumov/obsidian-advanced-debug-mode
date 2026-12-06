import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type { App } from 'obsidian';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import { Platform } from 'obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { getWindowWebContents } from './native-dev-tools.ts';

import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { NativeDevToolsComponent } from './native-dev-tools-component.ts';
import { DevToolsPanel } from './native-dev-tools.ts';

interface Context {
  readonly closeWindow: (win: Window) => void;
  readonly component: NativeDevToolsComponent;
  readonly main: FakeWindow;
  readonly openWindow: (win: Window) => void;
}

interface FakeWindow {
  readonly closeDevTools: ReturnType<typeof vi.fn>;
  readonly executeJavaScript: ReturnType<typeof vi.fn>;
  readonly openDevTools: ReturnType<typeof vi.fn>;
  readonly win: Window;
}

interface FakeWorkspaceWindow {
  readonly win: Window;
}

async function createContext(settings: Record<string, unknown>, alreadyOpenPopOuts: readonly Window[] = []): Promise<Context> {
  const main = createFakeWindow();
  type WindowListener = (workspaceWindow: FakeWorkspaceWindow, win: Window) => void;
  const listeners = new Map<string, WindowListener>();
  const app = castTo<App>({
    workspace: {
      iterateAllLeaves: (callback: (leaf: object) => void): void => {
        for (const win of [main.win, ...alreadyOpenPopOuts]) {
          callback({ getContainer: () => ({ win }) });
        }
      },
      offref: vi.fn(),
      on: (name: string, listener: WindowListener): object => {
        listeners.set(name, listener);
        return {};
      },
      onLayoutReady: (callback: () => void): void => {
        callback();
      },
      rootSplit: { win: main.win }
    }
  });
  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: {
      loadData: vi.fn().mockResolvedValue(settings),
      saveData: vi.fn().mockResolvedValue(undefined)
    },
    pluginEventSource: strictProxy<PluginEventSource>({ offref: vi.fn(), on: vi.fn().mockReturnValue({}) })
  });
  await pluginSettingsComponent.loadWithPromises();

  const component = new NativeDevToolsComponent({ app, mainWindow: main.win, pluginSettingsComponent });
  component.load();
  // Pop-outs are reached once the layout is ready, which `forEachWindow` waits for on a timer.
  await new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
  return {
    closeWindow: (win): void => {
      listeners.get('window-close')?.({ win }, win);
    },
    component,
    main,
    openWindow: (win): void => {
      listeners.get('window-open')?.({ win }, win);
    }
  };
}

function createFakeWindow(): FakeWindow {
  let isOpened = false;
  const executeJavaScript = vi.fn().mockResolvedValue(undefined);
  const closeDevTools = vi.fn(() => {
    isOpened = false;
  });
  const openDevTools = vi.fn(() => {
    isOpened = true;
  });
  const webContents = {
    closeDevTools,
    get devToolsWebContents(): NonNullable<ReturnType<typeof getWindowWebContents>>['devToolsWebContents'] {
      return isOpened ? { executeJavaScript } : null;
    },
    isDevToolsOpened: (): boolean => isOpened,
    once: (_eventName: string, listener: () => void): void => {
      queueMicrotask(listener);
    },
    openDevTools
  };
  const win = castTo<Window>({ electron: { remote: { getCurrentWebContents: () => webContents } } });
  return { closeDevTools, executeJavaScript, openDevTools, win };
}

describe('NativeDevToolsComponent', () => {
  let isSavedIsDesktopApp: boolean;

  function setIsDesktopApp(isDesktopApp: boolean): void {
    Object.defineProperty(Platform, 'isDesktopApp', { configurable: true, value: isDesktopApp });
  }

  beforeEach(() => {
    isSavedIsDesktopApp = Platform.isDesktopApp;
    setIsDesktopApp(true);
  });

  afterEach(() => {
    setIsDesktopApp(isSavedIsDesktopApp);
  });

  it('should leave DevTools closed on load by default', async () => {
    const { component, main } = await createContext({});

    expect(component.isAvailable()).toBe(true);
    expect(main.openDevTools).not.toHaveBeenCalled();
  });

  it('should open DevTools on the chosen panel on load, and in each pop-out', async () => {
    const { main, openWindow } = await createContext({ devToolsPanel: DevToolsPanel.Console, shouldOpenDevToolsOnLoad: true });
    await vi.waitFor(() => {
      expect(main.executeJavaScript).toHaveBeenCalledWith('DevToolsAPI.showPanel("console")');
    });

    const popOut = createFakeWindow();
    openWindow(popOut.win);
    await vi.waitFor(() => {
      expect(popOut.executeJavaScript).toHaveBeenCalledWith('DevToolsAPI.showPanel("console")');
    });
    expect(main.openDevTools).toHaveBeenCalledOnce();
  });

  it('should open DevTools in a pop-out that was already open on load', async () => {
    const popOut = createFakeWindow();
    const { main } = await createContext({ devToolsPanel: DevToolsPanel.Memory, shouldOpenDevToolsOnLoad: true }, [popOut.win]);

    await vi.waitFor(() => {
      expect(popOut.executeJavaScript).toHaveBeenCalledWith('DevToolsAPI.showPanel("heap-profiler")');
    });
    expect(main.openDevTools).toHaveBeenCalledOnce();
  });

  it('should leave DevTools of a pop-out that closes while loaded to the window', async () => {
    const { closeWindow, component, openWindow } = await createContext({ shouldCloseDevToolsOnUnload: true });
    const popOut = createFakeWindow();
    openWindow(popOut.win);
    await component.openDevTools(DevToolsPanel.Default, popOut.win);

    closeWindow(popOut.win);

    expect(popOut.closeDevTools).not.toHaveBeenCalled();
  });

  it('should close DevTools in every known window on unload when that is on', async () => {
    const { closeWindow, component, main, openWindow } = await createContext({ shouldCloseDevToolsOnUnload: true });
    const popOut = createFakeWindow();
    const closedPopOut = createFakeWindow();
    openWindow(popOut.win);
    openWindow(closedPopOut.win);
    closeWindow(closedPopOut.win);
    // A window Obsidian did not set up has no DevTools to close, and is skipped.
    openWindow(castTo<Window>({}));
    await component.openDevTools(DevToolsPanel.Default);
    await component.openDevTools(DevToolsPanel.Default, popOut.win);
    await component.openDevTools(DevToolsPanel.Default, closedPopOut.win);

    component.unload();

    expect(main.closeDevTools).toHaveBeenCalledOnce();
    expect(popOut.closeDevTools).toHaveBeenCalledOnce();
    expect(closedPopOut.closeDevTools).not.toHaveBeenCalled();
  });

  it('should keep DevTools open on unload by default', async () => {
    const { component, main } = await createContext({});
    await component.openDevTools(DevToolsPanel.Sources);

    component.unload();

    expect(main.executeJavaScript).toHaveBeenCalledWith('DevToolsAPI.showPanel("sources")');
    expect(main.closeDevTools).not.toHaveBeenCalled();
  });

  it('should do nothing off the desktop app', async () => {
    setIsDesktopApp(false);
    const { component, main } = await createContext({ shouldOpenDevToolsOnLoad: true });

    expect(component.isAvailable()).toBe(false);
    expect(main.openDevTools).not.toHaveBeenCalled();
  });

  it('should ignore a window without electron', async () => {
    const { component } = await createContext({});

    await expect(component.openDevTools(DevToolsPanel.Console, castTo<Window>({}))).resolves.toBeUndefined();
  });
});
