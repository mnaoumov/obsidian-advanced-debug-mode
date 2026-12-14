// The DevTools protocol debugger of a window's own renderer: Electron's `webContents.debugger`, reached through
// `@electron/remote`, which Obsidian puts on every window it creates, so no `require('electron')`.
//
// The allocation sampler and the CPU profile share it, and either may start while the other runs. Each one asks for an
// attachment here, and only the last release detaches, so neither cuts the other's session.

import type { InteropElectronModule } from '@obsidian-typings/obsidian-public-latest';

/**
 * The part of Electron's `Debugger` this plugin uses.
 */
export interface RendererDebugger {
  readonly attach: (protocolVersion?: string) => void;
  readonly detach: () => void;
  readonly isAttached: () => boolean;
  readonly sendCommand: (method: string, commandParams?: object) => Promise<unknown>;
}

interface Attachment {
  readonly count: number;
  // Whether this plugin attached the debugger, so it detaches it after the last release. A debugger someone else
  // attached, such as another plugin, is left attached.
  readonly isOwned: boolean;
}

interface WebContentsWithDebugger {
  readonly debugger: RendererDebugger;
}

const PROTOCOL_VERSION = '1.3';

const attachments = new WeakMap<RendererDebugger, Attachment>();

/**
 * Makes sure the debugger is attached until the returned release is called.
 *
 * @param rendererDebugger - The debugger.
 * @returns The release. Calling it more than once does nothing.
 */
export function acquireDebuggerAttachment(rendererDebugger: RendererDebugger): () => void {
  const current = attachments.get(rendererDebugger);
  if (current && current.count > 0) {
    attachments.set(rendererDebugger, { ...current, count: current.count + 1 });
  } else {
    const isOwned = !rendererDebugger.isAttached();
    if (isOwned) {
      rendererDebugger.attach(PROTOCOL_VERSION);
    }
    attachments.set(rendererDebugger, { count: 1, isOwned });
  }

  let isReleased = false;
  return (): void => {
    const attachment = attachments.get(rendererDebugger);
    if (isReleased || !attachment) {
      return;
    }
    isReleased = true;
    const count = attachment.count - 1;
    attachments.set(rendererDebugger, { ...attachment, count });
    if (count === 0 && attachment.isOwned && rendererDebugger.isAttached()) {
      rendererDebugger.detach();
    }
  };
}
/**
 * The debugger of a window's renderer, or `null` where Electron's `remote` is not there: on mobile, or in a window
 * Obsidian did not set up.
 *
 * @param win - The window.
 * @returns The debugger.
 */
export function getWindowDebugger(win: Window): null | RendererDebugger {
  const electron = win.electron as Partial<InteropElectronModule> | undefined;
  const webContents = electron?.remote?.getCurrentWebContents() as Partial<WebContentsWithDebugger> | undefined;
  return webContents?.debugger ?? null;
}
