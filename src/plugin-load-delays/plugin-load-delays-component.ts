import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  App,
  Plugin
} from 'obsidian';

import { registerAsyncEvent } from '@mnaoumov/obsidian-lib/components/async-events-component';
import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';
import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';

import type { PluginLoadTimes } from '../plugin-load-times/plugin-load-times.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type { PluginSettings } from '../settings/plugin-settings.ts';

import { PluginLoadDelayPosition } from '../settings/plugin-settings.ts';
import {
  delay,
  getPluginLoadDelayInMilliseconds
} from './plugin-load-delays.ts';

interface AppliedDelay {
  readonly delayInMilliseconds: number;
  readonly isPlugin: boolean;
  readonly name: string;
}

// Whatever Obsidian's own `loadPlugin` resolves with is handed on unchanged, a plugin that did not load included.
type LoadPluginResult = Awaited<ReturnType<App['plugins']['loadPlugin']>>;

interface PluginLoadDelaysComponentConstructorParams {
  readonly app: App;
  // `performance.now()` unless a test passes its own clock.
  readonly now?: () => number;
  readonly pluginId: string;
  readonly pluginLoadTimes: PluginLoadTimes;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  readonly random?: () => number;
}

interface PluginLoadDelaysComponentLoadPluginParams {
  readonly fallback: () => Promise<LoadPluginResult>;
  readonly pluginId: string;
}

/**
 * Inserts the configured delays into the loading of other plugins, and at startup into the metadata cache's first
 * resolve and the layout load, to show how plugins behave on a slow machine. The same `loadPlugin` patch times each
 * plugin's own load for {@link PluginLoadTimes}, without the delay it adds.
 *
 * Obsidian loads the enabled plugins one at a time, in the order of `community-plugins.json`, awaiting each `onload`,
 * and only then loads the vault, the metadata cache and the layout. Every step is called through its instance, so the
 * patches installed here cover every plugin that loads after this one. That is why, while the delays, the measurement or
 * the `Load first` setting is on, this plugin keeps itself first in that order, and at startup names any plugin that
 * still got there before it.
 */
export class PluginLoadDelaysComponent extends MonkeyAroundComponent {
  private readonly app: App;
  private readonly now: () => number;
  private readonly pluginId: string;
  private readonly pluginLoadTimes: PluginLoadTimes;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  private readonly random: () => number;
  private readonly startupDelays: AppliedDelay[] = [];

  public constructor(params: PluginLoadDelaysComponentConstructorParams) {
    super();
    this.app = params.app;
    this.now = params.now ?? ((): number => performance.now());
    this.pluginId = params.pluginId;
    this.pluginLoadTimes = params.pluginLoadTimes;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.random = params.random ?? Math.random;
  }

  public override onload(): void {
    const isStartup = !this.app.workspace.layoutReady;

    if (needsToLoadFirst(this.pluginSettingsComponent.settings)) {
      this.ensureLoadsFirst();
      if (isStartup) {
        this.reportPluginsLoadedEarlier();
      }
    }

    this.registerMethodPatch({
      $object: this.app.plugins,
      methodName: 'loadPlugin',
      patchHandler: ({ fallback, originalArguments: [pluginId] }) => this.loadPlugin({ fallback, pluginId })
    });

    if (isStartup) {
      this.registerMethodPatch({
        $object: this.app.metadataCache,
        methodName: 'initialize',
        patchHandler: async ({ fallback }) => {
          await this.delayStartupStep('metadata cache', this.pluginSettingsComponent.settings.metadataCacheInitializeDelayInMilliseconds);
          await fallback();
        }
      });
      this.registerMethodPatch({
        $object: this.app.workspace,
        methodName: 'loadLayout',
        patchHandler: async ({ fallback }) => {
          await this.delayStartupStep('layout', this.pluginSettingsComponent.settings.layoutLoadDelayInMilliseconds);
          await fallback();
          this.reportStartupDelays();
        }
      });
    }

    registerAsyncEvent(
      this,
      this.pluginSettingsComponent.on('saveSettings', (newState, oldState) => {
        const newValues = newState.effectiveValues;
        const oldValues = oldState.effectiveValues;
        const hasTurnedOnDelays = newValues.shouldDelayPluginLoading && !oldValues.shouldDelayPluginLoading;
        const hasTurnedOnMeasuring = newValues.shouldMeasurePluginLoadTimes && !oldValues.shouldMeasurePluginLoadTimes;
        const hasTurnedOnLoadFirst = newValues.shouldLoadFirst && !oldValues.shouldLoadFirst;
        const hasArmedStartupProfile = newValues.shouldProfileNextStartup && !oldValues.shouldProfileNextStartup;
        if (!hasTurnedOnDelays && !hasTurnedOnMeasuring && !hasTurnedOnLoadFirst && !hasArmedStartupProfile) {
          return;
        }

        this.ensureLoadsFirst();
        const messages: string[] = [];
        if (hasTurnedOnDelays) {
          messages.push('Plugin load delays are on. They apply to the plugins loaded from now on. Reload Obsidian to delay the startup as well.');
        }
        if (hasTurnedOnMeasuring) {
          messages.push('Plugin load times are measured from now on. Reload Obsidian to measure the startup.');
        }
        if (hasTurnedOnLoadFirst) {
          messages.push('This plugin loads first from the next start. Reload Obsidian to have it see the other plugins start.');
        }
        if (hasArmedStartupProfile) {
          messages.push('The next startup is profiled, from the load of this plugin to layout ready. Reload Obsidian to profile it.');
        }
        this.showNoticeWithReload((f) => {
          for (const [index, message] of messages.entries()) {
            if (index > 0) {
              f.createEl('br');
            }
            f.appendText(message);
          }
        });
      })
    );
  }

  private async delayStartupStep(name: string, delayInMilliseconds: number): Promise<void> {
    const { settings } = this.pluginSettingsComponent;
    if (!settings.shouldDelayPluginLoading || delayInMilliseconds <= 0) {
      return;
    }

    await delay(settings.pluginLoadDelayMode, delayInMilliseconds);
    this.recordStartupDelay({ delayInMilliseconds, isPlugin: false, name });
  }

  private ensureLoadsFirst(): void {
    const { enabledPlugins } = this.app.plugins;
    if (enabledPlugins.values().next().value === this.pluginId) {
      return;
    }

    // `enabledPlugins` is a `Set`, so its order is insertion order: rebuild it with this plugin first. When the user has
    // just enabled this plugin, Obsidian adds its id only after `onload`, so the id is added here, and Obsidian's own
    // add is then a no-op that keeps it first.
    const otherPluginIds = [...enabledPlugins].filter((pluginId) => pluginId !== this.pluginId);
    enabledPlugins.clear();
    enabledPlugins.add(this.pluginId);
    for (const pluginId of otherPluginIds) {
      enabledPlugins.add(pluginId);
    }
    invokeAsyncSafely(() => this.app.plugins.saveConfig());
  }

  private getPluginName(pluginId: string): string {
    return this.app.plugins.manifests[pluginId]?.name ?? pluginId;
  }

  private async loadPlugin(params: PluginLoadDelaysComponentLoadPluginParams): Promise<LoadPluginResult> {
    const { fallback, pluginId } = params;
    const { settings } = this.pluginSettingsComponent;
    // Obsidian's `loadPlugin` returns an already loaded plugin as is, so there is no load to delay or measure.
    if (pluginId === this.pluginId || Object.hasOwn(this.app.plugins.plugins, pluginId)) {
      return await fallback();
    }

    // Only Obsidian's own load is timed, so a delay added below never counts as the plugin's time.
    // A profiled startup is measured too, so its startup history entry exists to link the profile from.
    const shouldMeasure = settings.shouldMeasurePluginLoadTimes || (this.pluginLoadTimes.isStartupProfiled() && !this.app.workspace.layoutReady);
    const load = shouldMeasure ? (): Promise<LoadPluginResult> => this.measureLoad(pluginId, fallback) : fallback;
    if (!settings.shouldDelayPluginLoading) {
      return await load();
    }

    const delayInMilliseconds = getPluginLoadDelayInMilliseconds({ pluginId, random: this.random, settings });
    if (delayInMilliseconds <= 0) {
      return await load();
    }

    let plugin: LoadPluginResult;
    if (settings.pluginLoadDelayPosition === PluginLoadDelayPosition.BeforeOnload) {
      await delay(settings.pluginLoadDelayMode, delayInMilliseconds);
      plugin = await load();
    } else {
      plugin = await load();
      await delay(settings.pluginLoadDelayMode, delayInMilliseconds);
    }

    const appliedDelay = { delayInMilliseconds, isPlugin: true, name: this.getPluginName(pluginId) };
    if (this.app.workspace.layoutReady) {
      this.pluginNoticeComponent.showNotice(createFragment((f) => {
        f.appendText('Delayed the loading of ');
        appendAppliedDelays(f, [appliedDelay]);
        f.appendText('.');
      }));
    } else {
      this.recordStartupDelay(appliedDelay);
    }

    return plugin;
  }

  private async measureLoad(pluginId: string, fallback: () => Promise<LoadPluginResult>): Promise<LoadPluginResult> {
    const isStartup = !this.app.workspace.layoutReady;
    const start = this.now();
    let evaluationTimeInMilliseconds: null | number = null;
    const removeRegistrationTrap = this.trapRegistration(pluginId, () => {
      evaluationTimeInMilliseconds = this.now() - start;
    });
    try {
      return await fallback();
    } finally {
      removeRegistrationTrap();
      this.pluginLoadTimes.record({
        evaluationTimeInMilliseconds,
        isStartup,
        loadTimeInMilliseconds: this.now() - start,
        pluginId,
        timestamp: Date.now()
      });
    }
  }

  private recordStartupDelay(appliedDelay: AppliedDelay): void {
    this.startupDelays.push(appliedDelay);
    this.pluginLoadTimes.addAppliedStartupDelay(appliedDelay.delayInMilliseconds);
  }

  private reportPluginsLoadedEarlier(): void {
    // Obsidian registers a plugin before calling its `onload`, so this plugin is in the list too.
    const pluginIds = Object.keys(this.app.plugins.plugins).filter((pluginId) => pluginId !== this.pluginId);
    if (pluginIds.length === 0) {
      return;
    }

    const { settings } = this.pluginSettingsComponent;
    // With only `Load first` on, nothing of this plugin's own was skipped: it simply did not see those plugins start.
    const notDone = [
      settings.shouldDelayPluginLoading ? 'delayed' : '',
      settings.shouldMeasurePluginLoadTimes ? 'measured' : '',
      settings.shouldProfileNextStartup ? 'profiled' : ''
    ].filter(Boolean).join(' or ') || 'observed';
    this.showNoticeWithReload((f) => {
      f.appendText('These plugins loaded before ');
      appendCodeBlock(f, this.getPluginName(this.pluginId));
      f.appendText(`, so their loading was not ${notDone}: `);
      for (const [index, pluginId] of pluginIds.entries()) {
        if (index > 0) {
          f.appendText(', ');
        }
        appendCodeBlock(f, this.getPluginName(pluginId));
      }
      f.appendText(`. The load order is fixed now; reload Obsidian to have them ${notDone} too.`);
    });
  }

  private reportStartupDelays(): void {
    if (this.startupDelays.length === 0) {
      return;
    }

    const totalInMilliseconds = this.startupDelays.reduce((total, appliedDelay) => total + appliedDelay.delayInMilliseconds, 0);
    this.pluginNoticeComponent.showNotice(createFragment((f) => {
      f.appendText(`Delayed the startup by ${String(totalInMilliseconds)} ms: `);
      appendAppliedDelays(f, this.startupDelays);
      f.appendText('.');
    }));
    this.startupDelays.length = 0;
  }

  private showNoticeWithReload(appendMessage: (f: DocumentFragment) => void): void {
    this.pluginNoticeComponent.showNotice(createFragment((f) => {
      appendMessage(f);
      f.createEl('br');
      f.createEl('button', { text: 'Reload' }, (button) => {
        button.addEventListener('click', () => {
          invokeAsyncSafely(async () => {
            // The order fix is saved without waiting, and a reload must not overtake it.
            await this.app.plugins.saveConfig();
            this.app.commands.executeCommandById('app:reload');
          });
        });
      });
    }));
  }

  /**
   * Obsidian's `loadPlugin` reads and evaluates `main.js`, constructs the plugin, and then sets
   * `app.plugins.plugins[<id>]` right before it awaits `plugin.load()`. A one-shot accessor on that key marks the end of
   * the evaluation, and turns itself back into a plain data property on the set. It is not enumerable, so code that lists
   * the loaded plugins meanwhile does not see it, and its getter returns `undefined`, as the missing key did.
   */
  private trapRegistration(pluginId: string, onRegistered: () => void): () => void {
    // `loadPlugin` reaches the measurement only for a plugin that is not registered yet, so the key is free.
    const { plugins } = this.app.plugins;
    let isTrapped = true;
    Object.defineProperty(plugins, pluginId, {
      configurable: true,
      enumerable: false,
      get: (): undefined => undefined,
      set: (plugin: Plugin): void => {
        isTrapped = false;
        onRegistered();
        Object.defineProperty(plugins, pluginId, { configurable: true, enumerable: true, value: plugin, writable: true });
      }
    });
    return (): void => {
      if (!isTrapped) {
        return;
      }

      isTrapped = false;
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- The key is the trap this method put there.
      delete plugins[pluginId];
    };
  }
}

function appendAppliedDelays(f: DocumentFragment, appliedDelays: readonly AppliedDelay[]): void {
  for (const [index, appliedDelay] of appliedDelays.entries()) {
    if (index > 0) {
      f.appendText(', ');
    }
    if (appliedDelay.isPlugin) {
      appendCodeBlock(f, appliedDelay.name);
    } else {
      f.appendText(appliedDelay.name);
    }
    f.appendText(` (${String(appliedDelay.delayInMilliseconds)} ms)`);
  }
}

// The delays and the measurement cover only the plugins that load after this one, and so do DevTools opened on load,
// the console and debug namespace patches, and the long stack traces, which `shouldLoadFirst` is for. So does the
// startup CPU profile, which starts in this plugin's `onload`.
function needsToLoadFirst(settings: PluginSettings): boolean {
  return settings.shouldLoadFirst || settings.shouldDelayPluginLoading || settings.shouldMeasurePluginLoadTimes || settings.shouldProfileNextStartup;
}
