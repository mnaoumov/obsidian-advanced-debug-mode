import type { Mock } from 'vitest';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import {
  closeDevTools,
  DEV_TOOLS_PANELS,
  DevToolsPanel,
  getWindowWebContents,
  openDevTools
} from './native-dev-tools.ts';

type DevToolsWebContents = Parameters<typeof closeDevTools>[0];

interface FakeWebContents extends DevToolsWebContents {
  readonly closeDevTools: Mock<() => void>;
  readonly executeJavaScript: Mock<(code: string) => Promise<unknown>>;
  readonly openDevTools: Mock<() => void>;
}

function createFakeWebContents(isInitiallyOpened = false): FakeWebContents {
  let isOpened = isInitiallyOpened;
  let openedListener: (() => void) | null = null;
  const executeJavaScript = vi.fn<(code: string) => Promise<unknown>>().mockResolvedValue(undefined);
  return {
    closeDevTools: vi.fn(() => {
      isOpened = false;
    }),
    get devToolsWebContents(): DevToolsWebContents['devToolsWebContents'] {
      return isOpened ? { executeJavaScript } : null;
    },
    executeJavaScript,
    isDevToolsOpened: () => isOpened,
    once: (_eventName, listener): void => {
      openedListener = listener;
    },
    openDevTools: vi.fn(() => {
      isOpened = true;
      // Electron fires `devtools-opened` later, not inside the call.
      queueMicrotask(() => openedListener?.());
    })
  };
}

describe('getWindowWebContents', () => {
  it('should read the web contents from the window\'s electron remote', () => {
    const webContents = createFakeWebContents();
    const win = castTo<Window>({ electron: { remote: { getCurrentWebContents: (): DevToolsWebContents => webContents } } });

    expect(getWindowWebContents(win)).toBe(webContents);
  });

  it('should return null without electron or its remote', () => {
    expect(getWindowWebContents(castTo<Window>({}))).toBeNull();
    expect(getWindowWebContents(castTo<Window>({ electron: {} }))).toBeNull();
  });
});

describe('openDevTools', () => {
  it('should open closed DevTools, wait for them and show the panel', async () => {
    const webContents = createFakeWebContents();

    await openDevTools(webContents, DevToolsPanel.Memory);

    expect(webContents.openDevTools).toHaveBeenCalledOnce();
    expect(webContents.executeJavaScript).toHaveBeenCalledWith('DevToolsAPI.showPanel("heap-profiler")');
  });

  it('should only switch the panel when DevTools are open', async () => {
    const webContents = createFakeWebContents(true);

    await openDevTools(webContents, DevToolsPanel.Network);

    expect(webContents.openDevTools).not.toHaveBeenCalled();
    expect(webContents.executeJavaScript).toHaveBeenCalledWith('DevToolsAPI.showPanel("network")');
  });

  it('should show every panel with a command by its frontend id', async () => {
    const shownPanelIds: string[] = [];
    for (const panel of DEV_TOOLS_PANELS) {
      const webContents = createFakeWebContents(true);
      await openDevTools(webContents, panel);
      shownPanelIds.push(...webContents.executeJavaScript.mock.calls.map(([code]) => code));
    }

    expect(shownPanelIds).toEqual([
      'elements',
      'console',
      'sources',
      'network',
      'timeline',
      'heap-profiler',
      'resources'
    ].map((panelId) => `DevToolsAPI.showPanel("${panelId}")`));
  });

  it('should leave the panel alone for the default panel', async () => {
    const webContents = createFakeWebContents();

    await openDevTools(webContents, DevToolsPanel.Default);

    expect(webContents.openDevTools).toHaveBeenCalledOnce();
    expect(webContents.executeJavaScript).not.toHaveBeenCalled();
  });
});

describe('closeDevTools', () => {
  it('should close open DevTools only', () => {
    const closed = createFakeWebContents();
    closeDevTools(closed);
    expect(closed.closeDevTools).not.toHaveBeenCalled();

    const opened = createFakeWebContents(true);
    closeDevTools(opened);
    expect(opened.closeDevTools).toHaveBeenCalledOnce();
  });
});
