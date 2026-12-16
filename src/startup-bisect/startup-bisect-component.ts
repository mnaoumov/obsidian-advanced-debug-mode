import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App } from 'obsidian';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';

import type { PluginLoadTimes } from '../plugin-load-times/plugin-load-times.ts';
import type {
  StartupBisectResult,
  StartupBisectState
} from './startup-bisect.ts';

import { formatMilliseconds } from '../plugin-load-times/plugin-load-times.ts';
import { StartupBisectResultModal } from './startup-bisect-result-modal.ts';
import { StartupBisectStartModal } from './startup-bisect-start-modal.ts';
import {
  getRemainingRoundCount,
  getRoundEnabledPluginIds,
  parseStartupBisectResult,
  parseStartupBisectState,
  recordStartupBisectRound,
  startStartupBisect,
  StartupBisectOutcome
} from './startup-bisect.ts';

/**
 * Where the bisect keeps its state across the restarts. `app.loadLocalStorage` / `app.saveLocalStorage` unless a test
 * passes its own: per vault and per device, so a synced vault does not start a bisect on another device.
 */
export interface StartupBisectStorage {
  readonly load: (key: string) => unknown;
  readonly save: (key: string, value: unknown) => void;
}

interface StartupBisectComponentConstructorParams {
  readonly app: App;
  // `performance.now()` unless a test passes its own clock.
  readonly now?: () => number;
  readonly pluginId: string;
  readonly pluginLoadTimes: PluginLoadTimes;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly reloadDelayInMilliseconds?: number;
  readonly storage?: StartupBisectStorage;
}

interface StartupBisectComponentStartParams {
  readonly suspectPluginIds: readonly string[];
  readonly thresholdInMilliseconds: number;
}

const STATE_KEY = 'advanced-debug-mode:startup-bisect';
const RESULT_KEY = 'advanced-debug-mode:startup-bisect-result';
const DEFAULT_RELOAD_DELAY_IN_MILLISECONDS = 5000;
const MILLISECONDS_PER_SECOND = 1000;

/**
 * Narrows a slow startup to one plugin over several restarts. Each startup disables part of the suspects, measures the
 * time to layout ready and keeps the part that explains the slowness. The original plugin set, in its order, is put back
 * when the bisect finishes or is cancelled, without a restart.
 */
export class StartupBisectComponent extends ComponentEx {
  private readonly app: App;
  private baselineInMilliseconds: null | number = null;
  private readonly now: () => number;
  private readonly pluginId: string;
  private readonly pluginLoadTimes: PluginLoadTimes;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly reloadDelayInMilliseconds: number;
  private reloadTimeoutId: null | number = null;
  private readonly storage: StartupBisectStorage;

  public constructor(params: StartupBisectComponentConstructorParams) {
    super();
    this.app = params.app;
    this.now = params.now ?? ((): number => performance.now());
    this.pluginId = params.pluginId;
    this.pluginLoadTimes = params.pluginLoadTimes;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.reloadDelayInMilliseconds = params.reloadDelayInMilliseconds ?? DEFAULT_RELOAD_DELAY_IN_MILLISECONDS;
    this.storage = params.storage ?? {
      load: (key): unknown => this.app.loadLocalStorage(key),
      save: (key, value): void => {
        this.app.saveLocalStorage(key, value);
      }
    };
  }

  public async cancel(): Promise<void> {
    const state = this.getState();
    if (!state) {
      return;
    }

    this.clearReloadTimeout();
    this.storage.save(STATE_KEY, null);
    await this.restorePlugins(state.originalEnabledPluginIds);
    this.pluginNoticeComponent.showNotice('Startup bisect cancelled. The plugins enabled before it are enabled again.');
  }

  /**
   * The time to layout ready of this startup, without the plugin load delays, or `null` when this plugin loaded later.
   */
  public getBaselineInMilliseconds(): null | number {
    return this.baselineInMilliseconds;
  }

  public getLastResult(): null | StartupBisectResult {
    return parseStartupBisectResult(this.storage.load(RESULT_KEY));
  }

  public getPluginName(pluginId: string): string {
    return this.app.plugins.manifests[pluginId]?.name ?? pluginId;
  }

  /**
   * The enabled plugins a bisect can suspect, in the load order: every one but this plugin.
   */
  public getSuspectCandidatePluginIds(): string[] {
    return [...this.app.plugins.enabledPlugins].filter((pluginId) => pluginId !== this.pluginId);
  }

  public isRunning(): boolean {
    return this.getState() !== null;
  }

  public override onload(): void {
    this.register(() => {
      this.clearReloadTimeout();
    });

    if (this.app.workspace.layoutReady) {
      return;
    }

    const state = this.getState();
    // Read now: at this plugin's `onload`, `enabledPlugins` is still what `community-plugins.json` held at the start.
    const isPluginSetAsExpected = !state || haveSameItems(this.app.plugins.enabledPlugins, getRoundEnabledPluginIds(state));
    let isUnloaded = false;
    this.register(() => {
      isUnloaded = true;
    });
    this.app.workspace.onLayoutReady(() => {
      if (isUnloaded) {
        return;
      }
      const startupTimeInMilliseconds = this.now() - this.pluginLoadTimes.getAppliedStartupDelayInMilliseconds();
      this.baselineInMilliseconds = startupTimeInMilliseconds;
      if (!state) {
        return;
      }
      invokeAsyncSafely(async () => {
        if (isPluginSetAsExpected) {
          await this.handleRound(state, startupTimeInMilliseconds);
        } else {
          await this.abortOnChangedPluginSet(state);
        }
      });
    });
  }

  public openLastResult(): void {
    const result = this.getLastResult();
    if (result) {
      new StartupBisectResultModal({ app: this.app, result, startupBisectComponent: this }).open();
    }
  }

  public openStartModal(): void {
    new StartupBisectStartModal({ app: this.app, startupBisectComponent: this }).open();
  }

  public async start(params: StartupBisectComponentStartParams): Promise<void> {
    if (this.isRunning()) {
      return;
    }

    const state = startStartupBisect({
      baselineInMilliseconds: this.baselineInMilliseconds,
      originalEnabledPluginIds: [...this.app.plugins.enabledPlugins],
      suspectPluginIds: params.suspectPluginIds,
      thresholdInMilliseconds: params.thresholdInMilliseconds,
      timestamp: Date.now()
    });
    this.storage.save(STATE_KEY, state);
    await this.applyRound(state, `Startup bisect started with ${String(state.suspectPluginIds.length)} suspects.`);
  }

  private async abortOnChangedPluginSet(state: StartupBisectState): Promise<void> {
    this.storage.save(STATE_KEY, null);
    await this.restorePlugins(state.originalEnabledPluginIds);
    this.pluginNoticeComponent.showNotice(
      'Startup bisect cancelled: the plugins enabled at this startup are not the ones the bisect set. The plugins enabled before it are enabled again.'
    );
  }

  private async applyRound(state: StartupBisectState, message: string): Promise<void> {
    await this.setEnabledPlugins(getRoundEnabledPluginIds(state));
    const roundCount = getRemainingRoundCount(state.suspectPluginIds.length);
    this.pluginNoticeComponent.showNotice(createFragment((f) => {
      f.appendText(message);
      f.createEl('br');
      f.appendText(
        `Next startup disables ${String(state.pendingDisabledPluginIds.length)} of the ${String(state.suspectPluginIds.length)} suspects; at most ${String(roundCount)} more ${roundCount === 1 ? 'startup' : 'startups'}. Reloading in ${String(Math.round(this.reloadDelayInMilliseconds / MILLISECONDS_PER_SECOND))} s.`
      );
      f.createEl('br');
      f.createEl('button', { text: 'Reload now' }, (button) => {
        button.addEventListener('click', () => {
          this.reload();
        });
      });
      f.createEl('button', { text: 'Cancel bisect' }, (button) => {
        button.addEventListener('click', () => {
          invokeAsyncSafely(() => this.cancel());
        });
      });
    }));
    this.clearReloadTimeout();
    this.reloadTimeoutId = window.setTimeout(() => {
      this.reload();
    }, this.reloadDelayInMilliseconds);
  }

  private clearReloadTimeout(): void {
    if (this.reloadTimeoutId === null) {
      return;
    }

    window.clearTimeout(this.reloadTimeoutId);
    this.reloadTimeoutId = null;
  }

  private async finish(result: StartupBisectResult): Promise<void> {
    this.storage.save(STATE_KEY, null);
    this.storage.save(RESULT_KEY, result);
    await this.restorePlugins(result.originalEnabledPluginIds);
    this.pluginNoticeComponent.showNotice(createFragment((f) => {
      if (result.outcome === StartupBisectOutcome.Culprit) {
        f.appendText('Startup bisect finished: the slow startup comes from ');
        appendCodeBlock(f, this.getPluginName(result.candidatePluginId));
        f.appendText('.');
      } else {
        f.appendText('Startup bisect finished without a culprit.');
      }
      f.appendText(' The plugins enabled before it are enabled again.');
    }));
    this.openLastResult();
  }

  private getState(): null | StartupBisectState {
    return parseStartupBisectState(this.storage.load(STATE_KEY));
  }

  private async handleRound(state: StartupBisectState, startupTimeInMilliseconds: number): Promise<void> {
    const suspects = new Set(state.suspectPluginIds);
    const pluginLoadTimesInMilliseconds: Record<string, number> = {};
    for (const loadTime of this.pluginLoadTimes.getStartupLoadTimes()) {
      if (suspects.has(loadTime.pluginId)) {
        pluginLoadTimesInMilliseconds[loadTime.pluginId] = loadTime.loadTimeInMilliseconds;
      }
    }

    const step = recordStartupBisectRound(state, { pluginLoadTimesInMilliseconds, startupTimeInMilliseconds, timestamp: Date.now() });
    if (step.kind === 'done') {
      await this.finish(step.result);
      return;
    }

    this.storage.save(STATE_KEY, step.state);
    const round = step.state.rounds.at(-1);
    const verdict = round?.isSlow ? 'slow' : 'fast';
    await this.applyRound(
      step.state,
      `Startup bisect, startup ${String(step.state.rounds.length)}: layout ready after ${formatMilliseconds(startupTimeInMilliseconds)}, ${verdict} (threshold ${formatMilliseconds(state.thresholdInMilliseconds)}). ${String(step.state.suspectPluginIds.length)} suspects left.`
    );
  }

  private reload(): void {
    this.clearReloadTimeout();
    this.app.commands.executeCommandById('app:reload');
  }

  private async restorePlugins(originalEnabledPluginIds: readonly string[]): Promise<void> {
    await this.setEnabledPlugins(originalEnabledPluginIds);
    // The plugins the bisect disabled never loaded in this session; loading them needs no restart.
    for (const pluginId of originalEnabledPluginIds) {
      if (Object.hasOwn(this.app.plugins.plugins, pluginId)) {
        continue;
      }
      try {
        await this.app.plugins.enablePlugin(pluginId);
      } catch (error) {
        console.error('Could not enable the plugin again', { error, pluginId });
      }
    }
  }

  private async setEnabledPlugins(pluginIds: readonly string[]): Promise<void> {
    // `enabledPlugins` is a `Set`, so its order is insertion order, which is the order Obsidian saves and loads.
    const { enabledPlugins } = this.app.plugins;
    enabledPlugins.clear();
    for (const pluginId of pluginIds) {
      enabledPlugins.add(pluginId);
    }
    await this.app.plugins.saveConfig();
  }
}

function haveSameItems(actual: ReadonlySet<string>, expected: readonly string[]): boolean {
  return actual.size === new Set(expected).size && expected.every((item) => actual.has(item));
}
