// The DevTools protocol debugger of a window's own renderer: Electron's `webContents.debugger`, reached through
// `@electron/remote`, which Obsidian puts on every window it creates, so no `require('electron')`.
//
// The allocation sampler and the CPU profile share it, and either may start while the other runs. Each one asks for an
// attachment here, and only the last release detaches, so neither cuts the other's session.

/**
 * One DevTools protocol command.
 */
export interface DebuggerCommand {
  readonly method: string;
  readonly params?: object;
}

/**
 * The part of Electron's `Debugger` this plugin uses.
 */
export interface RendererDebugger {
  readonly attach: (protocolVersion?: string) => void;
  readonly detach: () => void;
  readonly isAttached: () => boolean;
  // Whether DevTools is open in the window.
  readonly isDevToolsOpen: () => boolean;
  // For commands whose result is not read, or is tiny: `@electron/remote` hands an object over as a proxy, and every
  // property read on it is a blocking round trip to the main process.
  readonly sendCommand: (method: string, commandParams?: object) => Promise<unknown>;
  // Sends the commands back to back, without waiting for one before sending the next, and returns the JSON of the array
  // of their results. The main process makes the string, so even a large profile crosses in one piece. It rejects when
  // any command fails.
  readonly sendCommandsForJson: (commands: readonly DebuggerCommand[]) => Promise<string>;
}

interface Attachment {
  readonly count: number;
  // Whether this plugin attached the debugger, so it detaches it after the last release. A debugger someone else
  // attached, such as another plugin, is left attached.
  readonly isOwned: boolean;
}

interface ElectronDebugger {
  readonly attach: (protocolVersion?: string) => void;
  readonly detach: () => void;
  readonly isAttached: () => boolean;
  readonly sendCommand: (method: string, commandParams?: object) => Promise<unknown>;
}

interface ElectronWebContents {
  readonly debugger: ElectronDebugger;
  readonly isDevToolsOpened: () => boolean;
}

interface MainProcessVm {
  readonly runInThisContext: (code: string) => unknown;
}

interface Remote {
  readonly getCurrentWebContents: () => Partial<ElectronWebContents>;
  readonly require: (moduleName: string) => unknown;
}

type SendCommandsInMainProcess = (electronDebugger: ElectronDebugger, commandsJson: string) => Promise<string>;

interface WindowElectron {
  readonly remote?: Remote;
}

const PROTOCOL_VERSION = '1.3';

// Runs in Electron's main process. A string, not a function's `toString()`, because the bundler may rewrite a
// function's body. Commands go in as JSON too, so nothing in either direction is a proxy.
const SEND_COMMANDS_SOURCE = `(async function sendCommands(electronDebugger, commandsJson) {
  const results = JSON.parse(commandsJson).map((command) => electronDebugger.sendCommand(command.method, command.params));
  return JSON.stringify(await Promise.all(results));
})`;

const attachments = new WeakMap<RendererDebugger, Attachment>();
const windowDebuggers = new WeakMap<ElectronDebugger, WindowDebugger>();

class WindowDebugger implements RendererDebugger {
  private sendCommandsInMainProcess: null | SendCommandsInMainProcess = null;

  public constructor(private readonly electronDebugger: ElectronDebugger, private readonly remote: Remote) {}

  public attach(protocolVersion?: string): void {
    this.electronDebugger.attach(protocolVersion);
  }

  public detach(): void {
    this.electronDebugger.detach();
  }

  public isAttached(): boolean {
    return this.electronDebugger.isAttached();
  }

  public isDevToolsOpen(): boolean {
    return this.remote.getCurrentWebContents().isDevToolsOpened?.() ?? false;
  }

  public async sendCommand(method: string, commandParams?: object): Promise<unknown> {
    return this.electronDebugger.sendCommand(method, commandParams);
  }

  public async sendCommandsForJson(commands: readonly DebuggerCommand[]): Promise<string> {
    this.sendCommandsInMainProcess ??= (this.remote.require('node:vm') as MainProcessVm).runInThisContext(SEND_COMMANDS_SOURCE) as SendCommandsInMainProcess;
    return this.sendCommandsInMainProcess(this.electronDebugger, JSON.stringify(commands));
  }
}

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
 * Obsidian did not set up. The same window gives the same object, which the shared attachment relies on.
 *
 * @param win - The window.
 * @returns The debugger.
 */
export function getWindowDebugger(win: Window): null | RendererDebugger {
  const remote = (win.electron as undefined | WindowElectron)?.remote;
  const electronDebugger = remote?.getCurrentWebContents().debugger;
  if (!remote || !electronDebugger) {
    return null;
  }

  let windowDebugger = windowDebuggers.get(electronDebugger);
  if (!windowDebugger) {
    windowDebugger = new WindowDebugger(electronDebugger, remote);
    windowDebuggers.set(electronDebugger, windowDebugger);
  }
  return windowDebugger;
}
