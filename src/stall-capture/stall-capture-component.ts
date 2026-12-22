import type { App } from 'obsidian';

import { registerAsyncEvent } from '@mnaoumov/obsidian-lib/components/async-events-component';
import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { Platform } from 'obsidian';

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  StallHeapSample,
  StallHeapStatistics
} from './stall-capture.ts';
import type {
  InstallStallWatchdog,
  StallWatchdogHandle
} from './stall-watchdog-source.ts';

import { getDiagnosticsFolder } from '../diagnostics/diagnostics-folder.ts';
import {
  acquireDebuggerAttachment,
  getWindowDebugger
} from '../diagnostics/renderer-debugger.ts';
import { MEMORY_TRAIL_FILE_NAME } from '../memory/memory-monitor.ts';
import {
  createStallHeapSample,
  HEALTH_FILE_NAME,
  STALL_HEARTBEAT_CHANNEL,
  STALL_HEARTBEAT_INTERVAL_IN_MILLISECONDS,
  STALL_PAUSE_TIMEOUT_IN_MILLISECONDS
} from './stall-capture.ts';
import { STALL_WATCHDOG_SOURCE } from './stall-watchdog-source.ts';

/**
 * The part of the renderer's Electron module the stall capture uses: `ipcRenderer` for the heartbeat, and
 * `@electron/remote` to install the watchdog in the main process.
 */
export interface StallCaptureElectron {
  readonly ipcRenderer: StallCaptureIpcRenderer;
  readonly remote: StallCaptureRemote;
}

/**
 * The part of `ipcRenderer` the heartbeat uses.
 */
export interface StallCaptureIpcRenderer {
  readonly send: (channel: string, heapSample: StallHeapSample) => void;
}

/**
 * The part of `@electron/remote` that installs the watchdog.
 */
export interface StallCaptureRemote {
  readonly getCurrentWebContents: () => unknown;
  readonly require: (moduleName: string) => unknown;
}

/**
 * What the stall capture takes from Node.js.
 */
export interface StallCaptureRuntime {
  readonly diagnosticsFolder: string;
  readonly getHeapStatistics: () => StallHeapStatistics;
}

interface MainProcessVm {
  readonly runInThisContext: (code: string) => unknown;
}

interface StallCaptureComponentConstructorParams {
  readonly app: App;
  // Read off the window on the desktop app when left out; `null` captures nothing.
  readonly electron?: null | StallCaptureElectron;
  // Built from Node.js on desktop when left out.
  readonly getRuntime?: () => StallCaptureRuntime;
  readonly pluginId: string;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // The main window's debugger when left out; `null` captures nothing.
  readonly rendererDebugger?: null | RendererDebugger;
}

/**
 * Captures the JavaScript stack of a renderer that stays busy for `stallThresholdInSeconds`: a freeze that never ends,
 * which the freeze monitor cannot report because it reports a frame only once it ends.
 *
 * The renderer cannot watch itself, so this installs a watchdog in Electron's main process (see
 * `stall-watchdog-source.ts`), sends it a heartbeat every second, and keeps the renderer's debugger attached with the
 * `Debugger` domain enabled, which the watchdog's `Debugger.pause` needs and which cannot be enabled during a stall.
 * Breakpoints of this session are deactivated, so a `debugger` statement does not stop the app.
 */
export class StallCaptureComponent extends ComponentEx {
  private readonly app: App;
  private readonly electron: null | StallCaptureElectron | undefined;
  // Bumped on each load, so a start that outlived its load cycle stands down.
  private generation = 0;
  private readonly getRuntimeOverride: (() => StallCaptureRuntime) | null;
  private isActive = false;
  private readonly pluginId: string;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  private readonly rendererDebugger: null | RendererDebugger | undefined;
  private startPromise: Promise<void> = noopAsync();

  public constructor(params: StallCaptureComponentConstructorParams) {
    super();
    this.app = params.app;
    this.electron = params.electron;
    this.getRuntimeOverride = params.getRuntime ?? null;
    this.pluginId = params.pluginId;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.rendererDebugger = params.rendererDebugger;
  }

  /**
   * Whether the watchdog is installed and the heartbeat runs.
   *
   * @returns Whether stalls are being watched.
   */
  public isCapturing(): boolean {
    return this.isActive;
  }

  public override onload(): void {
    registerAsyncEvent(
      this,
      this.pluginSettingsComponent.on('loadSettings', async (_loadedState, isInitialLoad) => {
        if (isInitialLoad) {
          return;
        }

        await this.reload();
      })
    );

    registerAsyncEvent(
      this,
      this.pluginSettingsComponent.on('saveSettings', async () => {
        await this.reload();
      })
    );

    this.generation++;
    this.startPromise = this.start(this.generation);
    invokeAsyncSafely(() => this.startPromise);
  }

  /**
   * Resolves once the start of the current load cycle installed the watchdog or skipped it.
   */
  public async whenStarted(): Promise<void> {
    await this.startPromise;
  }

  // The desktop guard is the first statement on purpose: the community directory's review accepts an early return only at the start of the function.
  private getDesktopRuntime(): null | StallCaptureRuntime {
    if (!Platform.isDesktop) {
      return null;
    }

    // The Node.js built-ins are loaded here, behind the desktop guard, so that no module reaches them through a static import.
    /* eslint-disable import-x/no-nodejs-modules, @typescript-eslint/no-require-imports, unicorn/prefer-module -- Guarded by Platform.isDesktop, which import-x cannot see and obsidianmd/no-nodejs-modules does; `require()` is the form that loads in the bundle. */
    const os = require('node:os') as typeof import('node:os');
    const path = require('node:path') as typeof import('node:path');
    const v8 = require('node:v8') as typeof import('node:v8');
    /* eslint-enable import-x/no-nodejs-modules, @typescript-eslint/no-require-imports, unicorn/prefer-module -- Back on after the desktop-guarded loads. */
    return {
      diagnosticsFolder: getDiagnosticsFolder({
        configuredFolder: this.pluginSettingsComponent.settings.memoryDiagnosticsFolder,
        joinPath: path.join,
        systemTemporaryFolder: os.tmpdir(),
        vaultName: this.app.vault.getName()
      }),
      getHeapStatistics: () => v8.getHeapStatistics()
    };
  }

  private async reload(): Promise<void> {
    this.unload();
    this.load();
    await this.startPromise;
  }

  private async start(generation: number): Promise<void> {
    if (!this.pluginSettingsComponent.settings.shouldCaptureStalls) {
      return;
    }

    const electron = this.electron === undefined ? getWindowElectron() : this.electron;
    const rendererDebugger = this.rendererDebugger === undefined ? getWindowDebugger(window) : this.rendererDebugger;
    const runtime = this.getRuntimeOverride ? this.getRuntimeOverride() : this.getDesktopRuntime();
    if (!electron || !rendererDebugger || !runtime) {
      return;
    }

    const release = acquireDebuggerAttachment(rendererDebugger);
    let handle: StallWatchdogHandle;
    try {
      // Installed before `Debugger.enable`, so it hears the `Debugger.scriptParsed` events that name the frames' scripts.
      const vm = electron.remote.require('vm') as MainProcessVm;
      const installStallWatchdog = vm.runInThisContext(STALL_WATCHDOG_SOURCE) as InstallStallWatchdog;
      handle = installStallWatchdog({
        diagnosticsFolder: runtime.diagnosticsFolder,
        healthFileName: HEALTH_FILE_NAME,
        heartbeatChannel: STALL_HEARTBEAT_CHANNEL,
        memoryTrailFileName: MEMORY_TRAIL_FILE_NAME,
        ownPluginId: this.pluginId,
        pauseTimeoutInMilliseconds: STALL_PAUSE_TIMEOUT_IN_MILLISECONDS,
        thresholdInMilliseconds: this.pluginSettingsComponent.settings.stallThresholdInSeconds * STALL_HEARTBEAT_INTERVAL_IN_MILLISECONDS,
        webContents: electron.remote.getCurrentWebContents()
      });
    } catch (error) {
      console.error('Could not install the stall watchdog in the main process', error);
      release();
      return;
    }

    try {
      await rendererDebugger.sendCommand('Debugger.enable');
      await rendererDebugger.sendCommand('Debugger.setBreakpointsActive', { active: false });
    } catch (error) {
      console.error('Could not enable the debugger for the stall capture', error);
      disposeWatchdog(handle);
      release();
      return;
    }

    if (!this._loaded || generation !== this.generation) {
      disposeWatchdog(handle);
      await disableDebugger(rendererDebugger, release);
      return;
    }

    const { ipcRenderer } = electron;
    const { getHeapStatistics } = runtime;
    function sendHeartbeat(): void {
      ipcRenderer.send(STALL_HEARTBEAT_CHANNEL, createStallHeapSample(getHeapStatistics(), Date.now()));
    }
    sendHeartbeat();
    // The main window's timer: the heartbeat must stop exactly when the main window's renderer is blocked.

    this.registerInterval(window.setInterval(sendHeartbeat, STALL_HEARTBEAT_INTERVAL_IN_MILLISECONDS));
    this.isActive = true;
    this.register(() => {
      this.isActive = false;
      disposeWatchdog(handle);
      invokeAsyncSafely(() => disableDebugger(rendererDebugger, release));
    });
  }
}

async function disableDebugger(rendererDebugger: RendererDebugger, release: () => void): Promise<void> {
  try {
    if (rendererDebugger.isAttached()) {
      await rendererDebugger.sendCommand('Debugger.disable');
    }
  } catch {
    // Detached meanwhile: the domain went with the session.
  } finally {
    release();
  }
}

function disposeWatchdog(handle: StallWatchdogHandle): void {
  try {
    handle.dispose();
  } catch (error) {
    console.error('Could not stop the stall watchdog', error);
  }
}

function getWindowElectron(): null | StallCaptureElectron {
  // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Obsidian sets `electron` on the main window, whose renderer is watched.
  const electron = window.electron as Partial<StallCaptureElectron> | undefined;
  return electron?.ipcRenderer && electron.remote ? electron as StallCaptureElectron : null;
}
