import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  App,
  PluginManifest
} from 'obsidian';
import type { Mock } from 'vitest';

import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { waitForAllAsyncOperations } from '@mnaoumov/typescript-test-toolkit/async-operation-tracking';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { PluginLoadTimes } from '../plugin-load-times/plugin-load-times.ts';
import { StartupBisectComponent } from './startup-bisect-component.ts';
import { StartupBisectOutcome } from './startup-bisect.ts';

const OWN_ID = 'advanced-debug-mode';
const ALL_PLUGINS = [OWN_ID, 'alpha', 'beta', 'gamma', 'delta'];
const RELOAD_DELAY_MS = 5000;
const SLOW_MS = 3000;
const FAST_MS = 800;
const mockResultOpen = vi.fn();
const mockStartOpen = vi.fn();

vi.mock('./startup-bisect-result-modal.ts', () => ({
  StartupBisectResultModal: class MockStartupBisectResultModal {
    public open(): void {
      mockResultOpen();
    }
  }
}));

vi.mock('./startup-bisect-start-modal.ts', () => ({
  StartupBisectStartModal: class MockStartupBisectStartModal {
    public open(): void {
      mockStartOpen();
    }
  }
}));

interface Startup {
  readonly app: TestApp;
  readonly component: StartupBisectComponent;
  readonly runLayoutReady: () => Promise<void>;
  readonly showNotice: Mock<PluginNoticeComponent['showNotice']>;
}

interface StartupOptions {
  readonly enabledPluginIds: readonly string[];
  readonly isLayoutReady?: boolean;
  readonly shouldUseDefaultClock?: boolean;
  readonly startupTimeInMilliseconds?: number;
}

interface TestApp {
  readonly commands: TestCommands;
  readonly plugins: TestPlugins;
}

interface TestCommands {
  readonly executeCommandById: Mock<(id: string) => boolean>;
}

interface TestPlugins {
  readonly enabledPlugins: Set<string>;
  readonly enablePlugin: Mock<(id: string) => Promise<boolean>>;
  readonly manifests: Record<string, PluginManifest>;
  readonly plugins: Record<string, unknown>;
  readonly saveConfig: Mock<() => Promise<void>>;
}

let storage: Map<string, unknown>;
// What `community-plugins.json` holds, as the last `saveConfig` wrote it.
let savedConfig: string[];

function clickButton(fragment: DocumentFragment, text: string): void {
  const button = [...fragment.querySelectorAll('button')].find((b) => b.textContent === text);
  if (!button) {
    throw new Error(`No ${text} button`);
  }
  button.click();
}

function createManifest(id: string): PluginManifest {
  return { author: 'test', description: '', id, minAppVersion: '0.0.0', name: `Name of ${id}`, version: '1.0.0' };
}

function createStartup(options: StartupOptions): Startup {
  const layoutReadyCallbacks: (() => void)[] = [];
  const enabledPlugins = new Set(options.enabledPluginIds);
  const plugins: TestPlugins = {
    enabledPlugins,
    enablePlugin: vi.fn((id: string) => {
      plugins.plugins[id] = {};
      return Promise.resolve(id !== 'broken');
    }),
    manifests: Object.fromEntries(ALL_PLUGINS.map((id) => [id, createManifest(id)])),
    plugins: Object.fromEntries(options.enabledPluginIds.map((id) => [id, {}])),
    saveConfig: vi.fn(() => {
      savedConfig = [...enabledPlugins];
      return noopAsync();
    })
  };
  const app = {
    commands: { executeCommandById: vi.fn(() => true) },
    loadLocalStorage: (key: string): unknown => storage.get(key) ?? null,
    plugins,
    saveLocalStorage: (key: string, value: unknown): void => {
      storage.set(key, structuredClone(value));
    },
    workspace: {
      layoutReady: options.isLayoutReady ?? false,
      onLayoutReady: (callback: () => void): void => {
        layoutReadyCallbacks.push(callback);
      }
    }
  };

  const pluginLoadTimes = new PluginLoadTimes();
  pluginLoadTimes.addAppliedStartupDelay(100);
  pluginLoadTimes.record({ evaluationTimeInMilliseconds: 10, isStartup: true, loadTimeInMilliseconds: 400, pluginId: 'alpha', timestamp: 0 });
  pluginLoadTimes.record({ evaluationTimeInMilliseconds: 10, isStartup: true, loadTimeInMilliseconds: 5, pluginId: 'not-a-suspect', timestamp: 0 });
  const showNotice = vi.fn<PluginNoticeComponent['showNotice']>();
  const component = new StartupBisectComponent({
    app: castTo<App>(app),
    ...(!options.shouldUseDefaultClock && { now: (): number => (options.startupTimeInMilliseconds ?? SLOW_MS) + 100 }),
    pluginId: OWN_ID,
    pluginLoadTimes,
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice }),
    reloadDelayInMilliseconds: RELOAD_DELAY_MS
  });
  component.load();

  return {
    app,
    component,
    async runLayoutReady(): Promise<void> {
      for (const callback of layoutReadyCallbacks) {
        callback();
      }
      await waitForAllAsyncOperations();
    },
    showNotice
  };
}

function getNoticeElement(startup: Startup): DocumentFragment {
  const message = startup.showNotice.mock.calls.at(-1)?.[0];
  if (!(message instanceof DocumentFragment)) {
    throw new TypeError('Expected a fragment notice');
  }
  return message;
}

function getNoticeText(startup: Startup): string {
  const message = startup.showNotice.mock.calls.at(-1)?.[0];
  return typeof message === 'string' ? message : message?.textContent ?? '';
}

describe('StartupBisectComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    storage = new Map();
    savedConfig = [...ALL_PLUGINS];
  });

  afterEach(() => {
    vi.useRealTimers();
    mockResultOpen.mockReset();
    mockStartOpen.mockReset();
  });

  it('should find the plugin that makes the startup slow over the restarts, then restore the plugin set', async () => {
    const first = createStartup({ enabledPluginIds: ALL_PLUGINS });
    await first.runLayoutReady();
    expect(first.component.getBaselineInMilliseconds()).toBe(SLOW_MS);
    expect(first.component.getSuspectCandidatePluginIds()).toEqual(['alpha', 'beta', 'gamma', 'delta']);
    expect(first.component.isRunning()).toBe(false);

    await first.component.start({ suspectPluginIds: ['alpha', 'beta', 'gamma', 'delta'], thresholdInMilliseconds: 2000 });
    expect(first.component.isRunning()).toBe(true);
    expect(savedConfig).toEqual([OWN_ID, 'alpha', 'beta']);
    expect(getNoticeText(first)).toContain('Startup bisect started with 4 suspects.');
    expect(getNoticeText(first)).toContain('at most 3 more startups. Reloading in 5 s.');
    vi.advanceTimersByTime(RELOAD_DELAY_MS);
    expect(first.app.commands.executeCommandById).toHaveBeenCalledWith('app:reload');
    first.component.unload();

    // `gamma` is the culprit: slow exactly while it is enabled.
    let step = 0;
    for (;;) {
      step++;
      const enabledAtStart = [...savedConfig];
      const isSlow = enabledAtStart.includes('gamma');
      const startup = createStartup({ enabledPluginIds: enabledAtStart, startupTimeInMilliseconds: isSlow ? SLOW_MS : FAST_MS });
      await startup.runLayoutReady();
      startup.component.unload();
      if (!startup.component.isRunning()) {
        expect(getNoticeText(startup)).toContain('the slow startup comes from Name of gamma.');
        expect(mockResultOpen).toHaveBeenCalledOnce();
        expect(savedConfig).toEqual(ALL_PLUGINS);
        expect(startup.app.plugins.enablePlugin.mock.calls.map(([id]) => id)).toEqual(ALL_PLUGINS.filter((id) => !enabledAtStart.includes(id)));
        break;
      }
      expect(getNoticeText(startup)).toContain(`startup ${String(step)}: layout ready after`);
      expect(step).toBeLessThan(5);
    }

    const result = first.component.getLastResult();
    expect(result?.outcome).toBe(StartupBisectOutcome.Culprit);
    expect(result?.candidatePluginId).toBe('gamma');
    expect(result?.rounds[0]?.pluginLoadTimesInMilliseconds).toEqual({ alpha: 400 });
    first.component.openLastResult();
    expect(mockResultOpen).toHaveBeenCalledTimes(2);
  });

  it('should load the plugins the bisect disabled when it restores them', async () => {
    const first = createStartup({ enabledPluginIds: ALL_PLUGINS });
    await first.runLayoutReady();
    await first.component.start({ suspectPluginIds: ['alpha', 'beta'], thresholdInMilliseconds: 2000 });
    first.component.unload();

    const second = createStartup({ enabledPluginIds: savedConfig, startupTimeInMilliseconds: FAST_MS });
    await second.runLayoutReady();

    expect(second.app.plugins.enablePlugin.mock.calls.map(([id]) => id)).toEqual(['beta']);
    expect(getNoticeText(second)).toContain('Startup bisect finished: the slow startup comes from Name of beta.');
  });

  it('should report a bisect that finds no culprit', async () => {
    const first = createStartup({ enabledPluginIds: ALL_PLUGINS, startupTimeInMilliseconds: FAST_MS });
    await first.runLayoutReady();
    await first.component.start({ suspectPluginIds: ['alpha'], thresholdInMilliseconds: 2000 });
    first.component.unload();

    const second = createStartup({ enabledPluginIds: savedConfig, startupTimeInMilliseconds: FAST_MS });
    await second.runLayoutReady();

    expect(getNoticeText(second)).toContain('Startup bisect finished without a culprit.');
    expect(second.component.getLastResult()?.outcome).toBe(StartupBisectOutcome.NeverSlow);
  });

  it('should cancel and restore when the plugin set changed between the startups', async () => {
    const first = createStartup({ enabledPluginIds: ALL_PLUGINS });
    await first.runLayoutReady();
    await first.component.start({ suspectPluginIds: ['alpha', 'beta', 'gamma', 'delta'], thresholdInMilliseconds: 2000 });
    first.component.unload();

    const second = createStartup({ enabledPluginIds: [...savedConfig, 'delta'] });
    await second.runLayoutReady();

    expect(second.component.isRunning()).toBe(false);
    expect(getNoticeText(second)).toContain('not the ones the bisect set');
    expect(savedConfig).toEqual(ALL_PLUGINS);
  });

  it('should cancel from the command and from the notice, and stop the pending reload', async () => {
    const first = createStartup({ enabledPluginIds: ALL_PLUGINS });
    await first.runLayoutReady();
    await first.component.start({ suspectPluginIds: ['alpha', 'beta'], thresholdInMilliseconds: 2000 });
    clickButton(getNoticeElement(first), 'Cancel bisect');
    await waitForAllAsyncOperations();

    expect(first.component.isRunning()).toBe(false);
    expect(getNoticeText(first)).toContain('Startup bisect cancelled.');
    expect(savedConfig).toEqual(ALL_PLUGINS);
    expect(first.app.plugins.enablePlugin).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RELOAD_DELAY_MS);
    expect(first.app.commands.executeCommandById).not.toHaveBeenCalled();

    await first.component.cancel();
    expect(first.showNotice).toHaveBeenCalledTimes(2);
  });

  it('should reload at once from the notice', async () => {
    const first = createStartup({ enabledPluginIds: ALL_PLUGINS });
    await first.runLayoutReady();
    await first.component.start({ suspectPluginIds: ['alpha', 'beta'], thresholdInMilliseconds: 2000 });
    clickButton(getNoticeElement(first), 'Reload now');

    expect(first.app.commands.executeCommandById).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(RELOAD_DELAY_MS);
    expect(first.app.commands.executeCommandById).toHaveBeenCalledOnce();
  });

  it('should not start a second bisect', async () => {
    const first = createStartup({ enabledPluginIds: ALL_PLUGINS });
    await first.component.start({ suspectPluginIds: ['alpha', 'beta'], thresholdInMilliseconds: 2000 });
    await first.component.start({ suspectPluginIds: ['gamma'], thresholdInMilliseconds: 2000 });

    expect(first.showNotice).toHaveBeenCalledOnce();
    first.component.unload();
    vi.advanceTimersByTime(RELOAD_DELAY_MS);
    expect(first.app.commands.executeCommandById).not.toHaveBeenCalled();
  });

  it('should log a plugin that cannot be enabled again', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const first = createStartup({ enabledPluginIds: [...ALL_PLUGINS, 'broken'] });
    await first.runLayoutReady();
    await first.component.start({ suspectPluginIds: ['broken'], thresholdInMilliseconds: 2000 });
    first.component.unload();

    const second = createStartup({ enabledPluginIds: savedConfig, startupTimeInMilliseconds: FAST_MS });
    second.app.plugins.enablePlugin.mockRejectedValueOnce(new Error('load failed'));
    await second.runLayoutReady();

    expect(consoleError).toHaveBeenCalledWith('Could not enable the plugin again', expect.objectContaining({ pluginId: 'broken' }));
    consoleError.mockRestore();
  });

  it('should measure nothing when loaded after the startup, or unloaded before layout ready', async () => {
    const late = createStartup({ enabledPluginIds: ALL_PLUGINS, isLayoutReady: true });
    await late.runLayoutReady();
    expect(late.component.getBaselineInMilliseconds()).toBeNull();

    const unloaded = createStartup({ enabledPluginIds: ALL_PLUGINS });
    unloaded.component.unload();
    await unloaded.runLayoutReady();
    expect(unloaded.component.getBaselineInMilliseconds()).toBeNull();
  });

  it('should read the time to layout ready from the performance clock by default', async () => {
    const startup = createStartup({ enabledPluginIds: ALL_PLUGINS, shouldUseDefaultClock: true });
    await startup.runLayoutReady();

    expect(startup.component.getBaselineInMilliseconds()).toEqual(expect.any(Number));
  });

  it('should open the start modal, and no result when there is none', () => {
    const startup = createStartup({ enabledPluginIds: ALL_PLUGINS });
    startup.component.openStartModal();
    startup.component.openLastResult();

    expect(mockStartOpen).toHaveBeenCalledOnce();
    expect(mockResultOpen).not.toHaveBeenCalled();
    expect(startup.component.getPluginName('unknown')).toBe('unknown');
  });
});
