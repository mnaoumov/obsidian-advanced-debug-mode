import type { App } from 'obsidian';

import { forEachWindow } from '@mnaoumov/obsidian-lib/components/all-windows-event-component';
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

    // The main window at once, and every pop-out, the ones already open at load included, once the layout is ready.
    forEachWindow({
      app: this.app,
      callback: (win) => {
        this.openOnLoadIfEnabled(win);
        return (): void => {
          this.closeOnUnloadIfEnabled(win);
        };
      },
      component: this
    });
  }

  public async openDevTools(panel: DevToolsPanel, win: Window = this.mainWindow): Promise<void> {
    const webContents = getWindowWebContents(win);
    if (!webContents) {
      return;
    }

    await openDevTools(webContents, panel);
  }

  // The per-window cleanup also runs when a pop-out closes while this component is still loaded; its DevTools go with
  // the window then, so only an unload closes them.
  private closeOnUnloadIfEnabled(win: Window): void {
    if (this._loaded || !this.pluginSettingsComponent.settings.shouldCloseDevToolsOnUnload) {
      return;
    }

    const webContents = getWindowWebContents(win);
    if (webContents) {
      closeDevTools(webContents);
    }
  }

  private openOnLoadIfEnabled(win: Window): void {
    const { devToolsPanel, shouldOpenDevToolsOnLoad } = this.pluginSettingsComponent.settings;
    if (!shouldOpenDevToolsOnLoad) {
      return;
    }

    invokeAsyncSafely(() => this.openDevTools(devToolsPanel, win));
  }
}
