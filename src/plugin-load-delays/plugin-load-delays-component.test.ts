import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { NoticeButton } from '@mnaoumov/obsidian-lib/notice-buttons';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type {
  App,
  Plugin,
  PluginManifest
} from 'obsidian';
import type { Mock } from 'vitest';

import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { waitForAllAsyncOperations } from '@mnaoumov/typescript-test-toolkit/async-operation-tracking';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { PluginLoadTimes } from '../plugin-load-times/plugin-load-times.ts';
import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import {
  PluginLoadDelayMode,
  PluginLoadDelayPosition
} from '../settings/plugin-settings.ts';
import { PluginLoadDelaysComponent } from './plugin-load-delays-component.ts';

const OWN_ID = 'advanced-debug-mode';
const DELAY_MS = 1000;

interface Context {
  readonly app: TestApp;
  readonly component: PluginLoadDelaysComponent;
  readonly loadedPlugin: Plugin;
  readonly originalLoadPlugin: Mock<(id: string) => Promise<Plugin>>;
  readonly pluginLoadTimes: PluginLoadTimes;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  readonly showNotice: Mock<PluginNoticeComponent['showNotice']>;
}

interface CreateContextOptions {
  readonly enabledPluginIds?: string[];
  readonly isLayoutReady?: boolean;
  readonly loadedPluginIds?: string[];
  // Moves the fake clock by this much inside each load, so a measured load time is exact.
  readonly loadTimeInMilliseconds?: number;
  readonly settings?: Record<string, unknown>;
  readonly shouldUseDefaultClock?: boolean;
}

interface TestApp {
  readonly commands: TestCommands;
  readonly metadataCache: TestMetadataCache;
  readonly plugins: TestPlugins;
  readonly workspace: TestWorkspace;
}

interface TestCommands {
  readonly executeCommandById: Mock<(id: string) => boolean>;
}

interface TestMetadataCache {
  readonly initialize: Mock<() => Promise<void>>;
}

interface TestPlugins {
  readonly enabledPlugins: Set<string>;
  readonly loadPlugin: (id: string) => Promise<Plugin>;
  readonly manifests: Record<string, PluginManifest>;
  readonly plugins: Record<string, Plugin>;
  readonly saveConfig: Mock<() => Promise<void>>;
}

interface TestWorkspace {
  readonly layoutReady: boolean;
  readonly loadLayout: Mock<() => Promise<void>>;
}

async function createContext(options: CreateContextOptions = {}): Promise<Context> {
  const loadedPlugin = castTo<Plugin>({ id: 'loaded' });
  const originalLoadPlugin = vi.fn(async (_id: string) => {
    if (options.loadTimeInMilliseconds !== undefined) {
      vi.advanceTimersByTime(options.loadTimeInMilliseconds);
    }
    await noopAsync();
    return loadedPlugin;
  });
  const app: TestApp = {
    commands: { executeCommandById: vi.fn(() => true) },
    metadataCache: { initialize: vi.fn(noopAsync) },
    plugins: {
      enabledPlugins: new Set(options.enabledPluginIds ?? [OWN_ID]),
      loadPlugin: originalLoadPlugin,
      manifests: {
        [OWN_ID]: createManifest(OWN_ID, 'Advanced Debug Mode'),
        'plugin-a': createManifest('plugin-a', 'Alpha')
      },
      plugins: Object.fromEntries((options.loadedPluginIds ?? [OWN_ID]).map((id) => [id, castTo<Plugin>({ id })])),
      saveConfig: vi.fn(noopAsync)
    },
    workspace: { layoutReady: options.isLayoutReady ?? false, loadLayout: vi.fn(noopAsync) }
  };

  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: {
      loadData: vi.fn().mockResolvedValue(options.settings ?? null),
      saveData: vi.fn().mockResolvedValue(undefined)
    },
    pluginEventSource: strictProxy<PluginEventSource>({
      offref: vi.fn(),
      on: vi.fn().mockReturnValue({})
    })
  });
  await pluginSettingsComponent.loadWithPromises();

  const showNotice = vi.fn<PluginNoticeComponent['showNotice']>();
  const pluginLoadTimes = new PluginLoadTimes();
  const component = new PluginLoadDelaysComponent({
    app: castTo<App>(app),
    ...(!options.shouldUseDefaultClock && { now: (): number => Date.now() }),
    pluginId: OWN_ID,
    pluginLoadTimes,
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice }),
    pluginSettingsComponent,
    random: (): number => 0
  });
  component.load();

  return { app, component, loadedPlugin, originalLoadPlugin, pluginLoadTimes, pluginSettingsComponent, showNotice };
}

function createManifest(id: string, name: string): PluginManifest {
  return { author: 'test', description: '', id, minAppVersion: '0.0.0', name, version: '1.0.0' };
}

function getNoticeText(showNotice: Context['showNotice']): string {
  const message = showNotice.mock.calls[0]?.[0];
  return typeof message === 'string' ? message : message?.textContent ?? '';
}

function getReloadButton(showNotice: Context['showNotice']): NoticeButton | null {
  return showNotice.mock.calls[0]?.[1]?.buttons?.[0] ?? null;
}

function onSettings(settings: Record<string, unknown>): Record<string, unknown> {
  return { defaultPluginLoadDelayInMilliseconds: DELAY_MS, shouldDelayPluginLoading: true, ...settings };
}

describe('PluginLoadDelaysComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should load plugins with no delay and leave the load order alone while off', async () => {
    const { app, loadedPlugin, originalLoadPlugin, showNotice } = await createContext({
      enabledPluginIds: ['plugin-a', OWN_ID],
      loadedPluginIds: ['plugin-a', OWN_ID]
    });

    expect(await app.plugins.loadPlugin('plugin-b')).toBe(loadedPlugin);
    expect(originalLoadPlugin).toHaveBeenCalledWith('plugin-b');
    expect([...app.plugins.enabledPlugins]).toEqual(['plugin-a', OWN_ID]);
    expect(app.plugins.saveConfig).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should move itself first and name the plugins that loaded before it at startup', async () => {
    const { app, showNotice } = await createContext({
      enabledPluginIds: ['plugin-a', 'plugin-b', OWN_ID],
      loadedPluginIds: ['plugin-a', 'plugin-b', OWN_ID],
      settings: onSettings({})
    });

    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a', 'plugin-b']);
    expect(app.plugins.saveConfig).toHaveBeenCalledOnce();
    expect(getNoticeText(showNotice)).toBe(
      'These plugins loaded before Advanced Debug Mode, so their loading was not delayed: Alpha, plugin-b. The load order is fixed now; reload Obsidian to have them delayed too.'
    );

    expect(getReloadButton(showNotice)?.text).toBe('Reload');
    await getReloadButton(showNotice)?.onClick();
    await waitForAllAsyncOperations();
    expect(app.plugins.saveConfig).toHaveBeenCalledTimes(2);
    expect(app.commands.executeCommandById).toHaveBeenCalledWith('app:reload');
  });

  it('should add its own id first when the user has just enabled it', async () => {
    const { app } = await createContext({ enabledPluginIds: ['plugin-a'], settings: onSettings({}) });
    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
  });

  it('should save nothing and say nothing when it already loads first', async () => {
    const { app, showNotice } = await createContext({ enabledPluginIds: [OWN_ID, 'plugin-a'], settings: onSettings({}) });
    expect(app.plugins.saveConfig).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should not report plugins loaded earlier when enabled after the layout is ready', async () => {
    const { app, showNotice } = await createContext({
      enabledPluginIds: ['plugin-a', OWN_ID],
      isLayoutReady: true,
      loadedPluginIds: ['plugin-a', OWN_ID],
      settings: onSettings({})
    });
    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should wait before the plugin loads in the before-onload position', async () => {
    vi.useFakeTimers();
    const { app, originalLoadPlugin } = await createContext({ settings: onSettings({}) });

    const promise = app.plugins.loadPlugin('plugin-a');
    await vi.advanceTimersByTimeAsync(DELAY_MS - 1);
    expect(originalLoadPlugin).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(originalLoadPlugin).toHaveBeenCalledWith('plugin-a');
  });

  it('should wait after the plugin loads in the after-onload position', async () => {
    vi.useFakeTimers();
    const { app, originalLoadPlugin } = await createContext({
      settings: onSettings({ pluginLoadDelayPosition: PluginLoadDelayPosition.AfterOnload })
    });

    let isDone = false;
    const promise = app.plugins.loadPlugin('plugin-a').then(() => {
      isDone = true;
    });
    await vi.advanceTimersByTimeAsync(DELAY_MS - 1);
    expect(originalLoadPlugin).toHaveBeenCalledWith('plugin-a');
    expect(isDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(isDone).toBe(true);
  });

  it('should not delay itself, a loaded plugin, or a plugin given 0', async () => {
    vi.useFakeTimers();
    const { app, originalLoadPlugin } = await createContext({
      loadedPluginIds: [OWN_ID, 'plugin-loaded'],
      settings: onSettings({ pluginLoadDelaysInMilliseconds: { 'plugin-zero': 0 } })
    });

    await app.plugins.loadPlugin(OWN_ID);
    await app.plugins.loadPlugin('plugin-loaded');
    await app.plugins.loadPlugin('plugin-zero');
    expect(originalLoadPlugin).toHaveBeenCalledTimes(3);
  });

  it('should report the startup delays once the layout has loaded', async () => {
    const SHORT_DELAY_MS = 1;
    const { app, showNotice } = await createContext({
      settings: onSettings({
        defaultPluginLoadDelayInMilliseconds: SHORT_DELAY_MS,
        layoutLoadDelayInMilliseconds: SHORT_DELAY_MS,
        metadataCacheInitializeDelayInMilliseconds: SHORT_DELAY_MS,
        pluginLoadDelayMode: PluginLoadDelayMode.Sync
      })
    });

    await app.plugins.loadPlugin('plugin-a');
    await app.plugins.loadPlugin('plugin-unknown');
    await app.metadataCache.initialize();
    expect(showNotice).not.toHaveBeenCalled();
    await app.workspace.loadLayout();

    expect(getNoticeText(showNotice)).toBe(
      'Delayed the startup by 4 ms: Alpha (1 ms), plugin-unknown (1 ms), metadata cache (1 ms), layout (1 ms).'
    );
  });

  it('should report nothing at startup when nothing was delayed', async () => {
    const { app, showNotice } = await createContext();
    await app.metadataCache.initialize();
    await app.workspace.loadLayout();
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should not patch the startup steps once the layout is ready, and report each plugin delay on its own', async () => {
    const SHORT_DELAY_MS = 1;
    const { app, showNotice } = await createContext({
      isLayoutReady: true,
      settings: onSettings({ defaultPluginLoadDelayInMilliseconds: SHORT_DELAY_MS, pluginLoadDelayMode: PluginLoadDelayMode.Sync })
    });

    expect(vi.isMockFunction(app.workspace.loadLayout)).toBe(true);
    await app.plugins.loadPlugin('plugin-a');
    expect(getNoticeText(showNotice)).toBe('Delayed the loading of Alpha (1 ms).');
  });

  it('should move itself first and offer a reload when switched on', async () => {
    const { app, pluginSettingsComponent, showNotice } = await createContext({ enabledPluginIds: ['plugin-a', OWN_ID] });

    await pluginSettingsComponent.editAndSave((settings) => {
      settings.shouldDelayPluginLoading = true;
    });
    await waitForAllAsyncOperations();
    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(getNoticeText(showNotice)).toBe(
      'Plugin load delays are on. They apply to the plugins loaded from now on. Reload Obsidian to delay the startup as well.'
    );

    await pluginSettingsComponent.editAndSave((settings) => {
      settings.defaultPluginLoadDelayInMilliseconds = DELAY_MS;
    });
    await waitForAllAsyncOperations();
    expect(showNotice).toHaveBeenCalledOnce();
  });

  it('should time only the load itself, not the delay before or after it', async () => {
    const LOAD_MS = 40;
    vi.useFakeTimers();
    for (const pluginLoadDelayPosition of [PluginLoadDelayPosition.BeforeOnload, PluginLoadDelayPosition.AfterOnload]) {
      const { app, pluginLoadTimes } = await createContext({
        loadTimeInMilliseconds: LOAD_MS,
        settings: onSettings({ pluginLoadDelayPosition, shouldMeasurePluginLoadTimes: true })
      });

      const promise = app.plugins.loadPlugin('plugin-a');
      await vi.advanceTimersByTimeAsync(DELAY_MS);
      await promise;

      expect(pluginLoadTimes.getStartupLoadTimes()).toEqual([
        expect.objectContaining({ isStartup: true, loadTimeInMilliseconds: LOAD_MS, pluginId: 'plugin-a' })
      ]);
      expect(pluginLoadTimes.getAppliedStartupDelayInMilliseconds()).toBe(DELAY_MS);
    }
  });

  it('should time loads with no delays, and count those after layout ready apart', async () => {
    const LOAD_MS = 25;
    vi.useFakeTimers();
    const { app, pluginLoadTimes } = await createContext({
      isLayoutReady: true,
      loadTimeInMilliseconds: LOAD_MS,
      settings: { shouldMeasurePluginLoadTimes: true }
    });

    await app.plugins.loadPlugin('plugin-a');
    await app.plugins.loadPlugin(OWN_ID);

    expect(pluginLoadTimes.getStartupLoadTimes()).toEqual([]);
    expect(pluginLoadTimes.getLaterLoadTimes()).toEqual([
      expect.objectContaining({ isStartup: false, loadTimeInMilliseconds: LOAD_MS, pluginId: 'plugin-a' })
    ]);
  });

  it('should split the evaluation from the onload where Obsidian registers the plugin', async () => {
    const EVALUATION_MS = 7;
    const ONLOAD_MS = 5;
    vi.useFakeTimers();
    const { app, loadedPlugin, originalLoadPlugin, pluginLoadTimes } = await createContext({ settings: { shouldMeasurePluginLoadTimes: true } });
    const keysWhileEvaluating: string[][] = [];
    const valuesWhileEvaluating: unknown[] = [];
    originalLoadPlugin.mockImplementationOnce(async (id: string) => {
      keysWhileEvaluating.push(Object.keys(app.plugins.plugins));
      valuesWhileEvaluating.push(app.plugins.plugins[id]);
      vi.advanceTimersByTime(EVALUATION_MS);
      app.plugins.plugins[id] = loadedPlugin;
      vi.advanceTimersByTime(ONLOAD_MS);
      await noopAsync();
      return loadedPlugin;
    });

    await app.plugins.loadPlugin('plugin-a');

    expect(keysWhileEvaluating).toEqual([[OWN_ID]]);
    expect(valuesWhileEvaluating).toEqual([undefined]);
    expect(Object.getOwnPropertyDescriptor(app.plugins.plugins, 'plugin-a')).toEqual({ configurable: true, enumerable: true, value: loadedPlugin, writable: true });
    expect(pluginLoadTimes.getStartupLoadTimes()).toEqual([
      expect.objectContaining({ evaluationTimeInMilliseconds: EVALUATION_MS, loadTimeInMilliseconds: EVALUATION_MS + ONLOAD_MS, pluginId: 'plugin-a' })
    ]);
  });

  it('should remove the registration trap from a load that never registers the plugin', async () => {
    const { app, originalLoadPlugin, pluginLoadTimes } = await createContext({ settings: { shouldMeasurePluginLoadTimes: true } });
    originalLoadPlugin.mockRejectedValueOnce(new Error('evaluation failed'));

    await expect(app.plugins.loadPlugin('plugin-a')).rejects.toThrow('evaluation failed');
    expect(Object.hasOwn(app.plugins.plugins, 'plugin-a')).toBe(false);
    expect(pluginLoadTimes.getStartupLoadTimes()).toEqual([expect.objectContaining({ evaluationTimeInMilliseconds: null, pluginId: 'plugin-a' })]);
  });

  it('should record a load that throws', async () => {
    const { app, originalLoadPlugin, pluginLoadTimes } = await createContext({ settings: { shouldMeasurePluginLoadTimes: true } });
    originalLoadPlugin.mockRejectedValueOnce(new Error('load failed'));

    await expect(app.plugins.loadPlugin('plugin-a')).rejects.toThrow('load failed');
    expect(pluginLoadTimes.getStartupLoadTimes().map((loadTime) => loadTime.pluginId)).toEqual(['plugin-a']);
  });

  it('should measure nothing while off', async () => {
    const { app, pluginLoadTimes } = await createContext({ settings: onSettings({}) });
    vi.useFakeTimers();
    const promise = app.plugins.loadPlugin('plugin-a');
    await vi.advanceTimersByTimeAsync(DELAY_MS);
    await promise;
    expect(pluginLoadTimes.getStartupLoadTimes()).toEqual([]);
  });

  it('should move itself first and name the plugins it could not measure', async () => {
    const { app, showNotice } = await createContext({
      enabledPluginIds: ['plugin-a', OWN_ID],
      loadedPluginIds: ['plugin-a', OWN_ID],
      settings: { shouldMeasurePluginLoadTimes: true }
    });

    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(getNoticeText(showNotice)).toBe(
      'These plugins loaded before Advanced Debug Mode, so their loading was not measured: Alpha. The load order is fixed now; reload Obsidian to have them measured too.'
    );
  });

  it('should move itself first and offer a reload when the measurement is switched on', async () => {
    const { app, pluginSettingsComponent, showNotice } = await createContext({ enabledPluginIds: ['plugin-a', OWN_ID] });

    await pluginSettingsComponent.editAndSave((settings) => {
      settings.shouldDelayPluginLoading = true;
      settings.shouldMeasurePluginLoadTimes = true;
    });
    await waitForAllAsyncOperations();
    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(getNoticeText(showNotice)).toBe(
      'Plugin load delays are on. They apply to the plugins loaded from now on. Reload Obsidian to delay the startup as well.Plugin load times are measured from now on. Reload Obsidian to measure the startup.'
    );
  });

  it('should move itself first and name the plugins it did not see start when only Load first is on', async () => {
    const { app, originalLoadPlugin, pluginLoadTimes, showNotice } = await createContext({
      enabledPluginIds: ['plugin-a', OWN_ID],
      loadedPluginIds: ['plugin-a', OWN_ID],
      settings: { shouldLoadFirst: true }
    });

    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(app.plugins.saveConfig).toHaveBeenCalledOnce();
    expect(getNoticeText(showNotice)).toBe(
      'These plugins loaded before Advanced Debug Mode, so their loading was not observed: Alpha. The load order is fixed now; reload Obsidian to have them observed too.'
    );

    await app.plugins.loadPlugin('plugin-b');
    expect(originalLoadPlugin).toHaveBeenCalledWith('plugin-b');
    expect(pluginLoadTimes.getStartupLoadTimes()).toEqual([]);
  });

  it('should move itself first and offer a reload when Load first is switched on', async () => {
    const { app, pluginSettingsComponent, showNotice } = await createContext({ enabledPluginIds: ['plugin-a', OWN_ID] });

    await pluginSettingsComponent.editAndSave((settings) => {
      settings.shouldLoadFirst = true;
    });
    await waitForAllAsyncOperations();
    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(getNoticeText(showNotice)).toBe(
      'This plugin loads first from the next start. Reload Obsidian to have it see the other plugins start.'
    );
  });

  it('should leave the load order as it is when Load first is switched off', async () => {
    const { app, pluginSettingsComponent, showNotice } = await createContext({
      enabledPluginIds: [OWN_ID, 'plugin-a'],
      settings: { shouldLoadFirst: true }
    });

    await pluginSettingsComponent.editAndSave((settings) => {
      settings.shouldLoadFirst = false;
    });
    await waitForAllAsyncOperations();
    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(app.plugins.saveConfig).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should name every switch turned on together in one notice', async () => {
    const { pluginSettingsComponent, showNotice } = await createContext({ enabledPluginIds: ['plugin-a', OWN_ID] });

    await pluginSettingsComponent.editAndSave((settings) => {
      settings.shouldLoadFirst = true;
      settings.shouldMeasurePluginLoadTimes = true;
    });
    await waitForAllAsyncOperations();
    expect(showNotice).toHaveBeenCalledOnce();
    expect(getNoticeText(showNotice)).toBe(
      'Plugin load times are measured from now on. Reload Obsidian to measure the startup.This plugin loads first from the next start. Reload Obsidian to have it see the other plugins start.'
    );
  });

  it('should move itself first and name the plugins it could not profile while the startup profile is armed', async () => {
    const { app, showNotice } = await createContext({
      enabledPluginIds: ['plugin-a', OWN_ID],
      loadedPluginIds: ['plugin-a', OWN_ID],
      settings: { shouldProfileNextStartup: true }
    });

    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(getNoticeText(showNotice)).toBe(
      'These plugins loaded before Advanced Debug Mode, so their loading was not profiled: Alpha. The load order is fixed now; reload Obsidian to have them profiled too.'
    );
  });

  it('should move itself first and offer a reload when the startup profile is armed', async () => {
    const { app, pluginSettingsComponent, showNotice } = await createContext({ enabledPluginIds: ['plugin-a', OWN_ID] });

    await pluginSettingsComponent.editAndSave((settings) => {
      settings.shouldProfileNextStartup = true;
    });
    await waitForAllAsyncOperations();
    expect([...app.plugins.enabledPlugins]).toEqual([OWN_ID, 'plugin-a']);
    expect(getNoticeText(showNotice)).toBe(
      'The next startup is profiled, from the load of this plugin to layout ready. Reload Obsidian to profile it.'
    );
  });

  it('should measure a profiled startup with the measurement off, and nothing after it', async () => {
    const LOAD_MS = 40;
    vi.useFakeTimers();
    const startup = await createContext({ loadTimeInMilliseconds: LOAD_MS });
    startup.pluginLoadTimes.setStartupCpuProfilePath(Promise.resolve(null));
    await startup.app.plugins.loadPlugin('plugin-a');
    expect(startup.pluginLoadTimes.getStartupLoadTimes()).toEqual([
      expect.objectContaining({ isStartup: true, loadTimeInMilliseconds: LOAD_MS, pluginId: 'plugin-a' })
    ]);

    const later = await createContext({ isLayoutReady: true, loadTimeInMilliseconds: LOAD_MS });
    later.pluginLoadTimes.setStartupCpuProfilePath(Promise.resolve(null));
    await later.app.plugins.loadPlugin('plugin-a');
    expect(later.pluginLoadTimes.getLaterLoadTimes()).toEqual([]);
  });

  it('should time a load with performance.now() by default', async () => {
    const { app, pluginLoadTimes } = await createContext({ settings: { shouldMeasurePluginLoadTimes: true }, shouldUseDefaultClock: true });
    await app.plugins.loadPlugin('plugin-a');
    expect(pluginLoadTimes.getStartupLoadTimes()[0]?.loadTimeInMilliseconds).toBeGreaterThanOrEqual(0);
  });

  it('should offer a reload when only the measurement is switched on', async () => {
    const { pluginSettingsComponent, showNotice } = await createContext({ enabledPluginIds: ['plugin-a', OWN_ID] });

    await pluginSettingsComponent.editAndSave((settings) => {
      settings.shouldMeasurePluginLoadTimes = true;
    });
    await waitForAllAsyncOperations();
    expect(getNoticeText(showNotice)).toBe('Plugin load times are measured from now on. Reload Obsidian to measure the startup.');
  });

  it('should put the original methods back on unload', async () => {
    const { app, component, originalLoadPlugin } = await createContext();
    expect(app.plugins.loadPlugin).not.toBe(originalLoadPlugin);
    component.unload();
    expect(app.plugins.loadPlugin).toBe(originalLoadPlugin);
  });
});
