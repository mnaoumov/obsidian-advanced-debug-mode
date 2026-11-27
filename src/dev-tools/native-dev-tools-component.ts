import type { App } from 'obsidian';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { Platform } from 'obsidian';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type { DevToolsPanel } from './native-dev-tools.ts';

import {
  closeDevTools,
  getWindowWebContents,
  openDevTools
} from './native-dev-tools.ts';

interface NativeDevToolsComponentConstructorParams {
  readonly app: App;
  readonly mainWindow: Window;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

export class NativeDevToolsComponent extends ComponentEx {
  private readonly app: App;
  private readonly mainWindow: Window;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  // The main window and every pop-out opened while this plugin is loaded, so unload can close DevTools in each.
  private readonly windows = new Set<Window>();

  public constructor(params: NativeDevToolsComponentConstructorParams) {
    super();
    this.app = params.app;
    this.mainWindow = params.mainWindow;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
  }

  // The desktop app only: `Platform.isDesktopApp` holds while mobile is emulated too, and DevTools work there as well.
  public isAvailable(): boolean {
    return Platform.isDesktopApp && getWindowWebContents(this.mainWindow) !== null;
  }

  public override onload(): void {
    if (!this.isAvailable()) {
      return;
    }

    this.windows.add(this.mainWindow);
    this.openOnLoadIfEnabled(this.mainWindow);

    this.registerEvent(
      this.app.workspace.on('window-open', (_workspaceWindow, win) => {
        this.windows.add(win);
        this.openOnLoadIfEnabled(win);
      })
    );
    this.registerEvent(
      this.app.workspace.on('window-close', (_workspaceWindow, win) => {
        this.windows.delete(win);
      })
    );

    this.register(() => {
      if (this.pluginSettingsComponent.settings.shouldCloseDevToolsOnUnload) {
        for (const win of this.windows) {
          const webContents = getWindowWebContents(win);
          if (webContents) {
            closeDevTools(webContents);
          }
        }
      }

      this.windows.clear();
    });
  }

  public async openDevTools(panel: DevToolsPanel, win: Window = this.mainWindow): Promise<void> {
    const webContents = getWindowWebContents(win);
    if (!webContents) {
      return;
    }

    await openDevTools(webContents, panel);
  }

  private openOnLoadIfEnabled(win: Window): void {
    const { devToolsPanel, shouldOpenDevToolsOnLoad } = this.pluginSettingsComponent.settings;
    if (!shouldOpenDevToolsOnLoad) {
      return;
    }

    invokeAsyncSafely(() => this.openDevTools(devToolsPanel, win));
  }
}
