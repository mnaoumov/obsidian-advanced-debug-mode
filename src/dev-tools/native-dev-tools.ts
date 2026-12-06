// Chromium's DevTools, as Electron opens them for a window. Not `eruda`, which is the in-page DevTools for mobile.

import type { InteropElectronModule } from '@obsidian-typings/obsidian-public-latest';

export enum DevToolsPanel {
  Application = 'Application',
  Console = 'Console',
  // Whatever panel DevTools shows when it opens, which is the one used last.
  Default = 'Default',
  Elements = 'Elements',
  Memory = 'Memory',
  Network = 'Network',
  Performance = 'Performance',
  Sources = 'Sources'
}

// The panels that have an `Open DevTools on <panel>` command, in the order of DevTools' own tab strip.
export const DEV_TOOLS_PANELS: readonly DevToolsPanel[] = [
  DevToolsPanel.Elements,
  DevToolsPanel.Console,
  DevToolsPanel.Sources,
  DevToolsPanel.Network,
  DevToolsPanel.Performance,
  DevToolsPanel.Memory,
  DevToolsPanel.Application
];

// The ids the DevTools frontend knows its panels by. Each one was checked against the tab it selects in Obsidian's renderer.
const PANEL_IDS: Readonly<Record<DevToolsPanel, null | string>> = {
  [DevToolsPanel.Application]: 'resources',
  [DevToolsPanel.Console]: 'console',
  [DevToolsPanel.Default]: null,
  [DevToolsPanel.Elements]: 'elements',
  [DevToolsPanel.Memory]: 'heap-profiler',
  [DevToolsPanel.Network]: 'network',
  [DevToolsPanel.Performance]: 'timeline',
  [DevToolsPanel.Sources]: 'sources'
};

interface DevToolsFrontendWebContents {
  readonly executeJavaScript: (code: string) => Promise<unknown>;
}

// The part of Electron's `WebContents` this plugin uses.
interface DevToolsWebContents {
  readonly closeDevTools: () => void;
  readonly devToolsWebContents: DevToolsFrontendWebContents | null;
  readonly isDevToolsOpened: () => boolean;
  readonly once: (eventName: 'devtools-opened', listener: () => void) => void;
  readonly openDevTools: () => void;
}

export function closeDevTools(webContents: DevToolsWebContents): void {
  if (webContents.isDevToolsOpened()) {
    webContents.closeDevTools();
  }
}

// Obsidian's desktop app puts `electron`, with `@electron/remote` as its `remote`, on every window it creates, the pop-outs too.
// `null` where there is none: on mobile, or in a window Obsidian did not set up. `obsidian-typings` declares both as always
// there, which holds only on desktop, so they are read as possibly missing.
export function getWindowWebContents(win: Window): DevToolsWebContents | null {
  const electron = win.electron as Partial<InteropElectronModule> | undefined;
  return electron?.remote?.getCurrentWebContents() ?? null;
}

export async function openDevTools(webContents: DevToolsWebContents, panel: DevToolsPanel): Promise<void> {
  if (!webContents.isDevToolsOpened()) {
    const openedPromise = new Promise<void>((resolve) => {
      webContents.once('devtools-opened', resolve);
    });
    webContents.openDevTools();
    await openedPromise;
  }

  const panelId = getDevToolsPanelId(panel);
  if (panelId === null) {
    return;
  }

  // `DevToolsAPI` is the frontend's embedder API, the one Chromium's own shell uses to switch panels. The desktop integration
  // test shows it is there once `devtools-opened` fires, and that a switch sent then, before the frontend has drawn, lands.
  await webContents.devToolsWebContents?.executeJavaScript(`DevToolsAPI.showPanel(${JSON.stringify(panelId)})`);
}

function getDevToolsPanelId(panel: DevToolsPanel): null | string {
  return PANEL_IDS[panel];
}
