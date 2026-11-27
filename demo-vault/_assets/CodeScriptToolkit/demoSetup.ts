import type { App } from 'obsidian';

import { configureCommunityPlugin } from '@mnaoumov/obsidian-lib/community-plugins';
import { Notice } from 'obsidian';

const PLUGIN_ID = 'advanced-debug-mode';

interface DemoSettingsPatch {
  readonly debugSwitches?: Record<string, boolean>;
  readonly defaultPluginLoadDelayInMilliseconds?: number;
  readonly devToolsPanel?: string;
  readonly shouldCloseDevToolsOnUnload?: boolean;
  readonly shouldDelayPluginLoading?: boolean;
  readonly shouldIncludeAsyncLongStackTraces?: boolean;
  readonly shouldIncludeInternalStackFrames?: boolean;
  readonly shouldIncludeLongStackTraces?: boolean;
  readonly shouldIncludeTimedOutTasksDetails?: boolean;
  readonly shouldOpenDevToolsOnLoad?: boolean;
  readonly shouldTimeoutLongRunningTasks?: boolean;
  readonly stackTraceLimit?: number;
}

// The part of the `electron` module Obsidian puts on each desktop window that `closeDevTools` uses.
interface Electron {
  readonly remote?: ElectronRemote;
}

interface ElectronRemote {
  readonly getCurrentWebContents: () => WebContents;
}

interface WebContents {
  readonly closeDevTools: () => void;
}

/**
 * Fires the app-wide shared abort, cancelling whichever long-running operation is in flight — in any
 * plugin built on `@mnaoumov/obsidian-lib`, not just this one.
 *
 * Safe to press with nothing running: the abort is signalled, no listener hears it, and the controller
 * replaces its signal with a fresh one, so the next operation is not born cancelled.
 *
 * Manual equivalent: **`Advanced Debug Mode`: Abort the running operation** in the Command Palette, or the
 * **Abort** button in the plugin's settings.
 */
export function abortSharedOperation(app: App): void {
  app.commands.executeCommandById(`${PLUGIN_ID}:abort-shared-operation`);
}

/**
 * Applies a settings patch, live, through the plugin's own settings component.
 *
 * Manual equivalent: change the same option in **Settings -> Community plugins -> `Advanced Debug Mode`**.
 */
export async function changeSettings(app: App, patch: DemoSettingsPatch): Promise<void> {
  await configureCommunityPlugin({ app, pluginId: PLUGIN_ID, settings: patch });
  new Notice('Applied.');
}

/**
 * Closes Obsidian's own DevTools in the active window, if they are open. Desktop only.
 *
 * Manual equivalent: `Ctrl` + `Shift` + `I`, or the close button of the DevTools pane.
 */
export function closeDevTools(): void {
  const webContents = (Reflect.get(activeWindow, 'electron') as Electron | undefined)?.remote?.getCurrentWebContents();
  if (!webContents) {
    new Notice('Obsidian\'s DevTools are desktop only.');
    return;
  }

  webContents.closeDevTools();
}

/**
 * Opens Obsidian's own DevTools on the Console panel, in the active window. Desktop only: on mobile the command is not
 * offered, so this shows a notice instead.
 *
 * Manual equivalent: **`Advanced Debug Mode`: Open DevTools on Console** in the Command Palette.
 */
export function openDevToolsOnConsole(app: App): void {
  if (!app.commands.executeCommandById(`${PLUGIN_ID}:open-dev-tools-on-console`)) {
    new Notice('Obsidian\'s DevTools are desktop only. On mobile, use the DevTools button above.');
  }
}

/**
 * Opens the Plugin debug messages view: every installed plugin with a checkbox, a filter, and all on / all off.
 *
 * Manual equivalent: **`Advanced Debug Mode`: Open plugin debug messages** in the Command Palette, the bug icon in the
 * ribbon, or **Open as a view** in the plugin's settings.
 */
export function openPluginDebugMessagesView(app: App): void {
  app.commands.executeCommandById(`${PLUGIN_ID}:open-plugin-debug-messages-view`);
}

/**
 * Reports whether Obsidian's debug mode is currently on, without changing it.
 *
 * Worth having its own button: everything in this vault reads differently depending on the answer, and
 * the toggle reloads plugins, so checking by flipping it is a destructive way to ask.
 *
 * Manual equivalent: look at the **Debug mode** toggle in the plugin's settings.
 */
export function reportDebugMode(app: App): void {
  const isEnabled = app.loadLocalStorage('DebugMode') === '1';
  new Notice(isEnabled ? 'Debug mode is ON — stack frames point at real source files.' : 'Debug mode is OFF — stack frames point at bundled main.js.');
}

/**
 * Turns Obsidian's own debug mode on or off.
 *
 * This is not a plugin setting — it is `app.debugMode()`, backed by the `DebugMode` local-storage key,
 * which is why the plugin wraps it in the first place. Obsidian reloads its plugins afterwards so the
 * source maps take effect.
 *
 * Manual equivalent: toggle **Debug mode** in **Settings -> Community plugins -> `Advanced Debug Mode`**.
 */
export function setDebugMode(app: App, isEnabled: boolean): void {
  new Notice(isEnabled ? 'Turning debug mode on — plugins reload.' : 'Turning debug mode off — plugins reload.');
  app.debugMode(isEnabled);
}

/**
 * Shows or hides the floating DevTools button.
 *
 * Manual equivalent: **`Advanced Debug Mode`: Toggle DevTools button** in the Command Palette.
 */
export function toggleDevToolsButton(app: App): void {
  app.commands.executeCommandById(`${PLUGIN_ID}:toggle-dev-tools-button`);
}