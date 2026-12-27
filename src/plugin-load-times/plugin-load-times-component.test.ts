import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type {
  App,
  PluginManifest
} from 'obsidian';
import type { Mock } from 'vitest';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { waitForAllAsyncOperations } from '@mnaoumov/typescript-test-toolkit/async-operation-tracking';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  mkdtempSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Platform } from 'obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { StartupHistoryWriter } from './plugin-load-times-component.ts';

import { LogsComponent } from '../diagnostics/logs-component.ts';
import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { PluginLoadTimesComponent } from './plugin-load-times-component.ts';
import { PluginLoadTimes } from './plugin-load-times.ts';

const OWN_ID = 'advanced-debug-mode';
const LAYOUT_READY_MS = 2500;
const mockOpen = vi.fn();

vi.mock('./plugin-load-times-modal.ts', () => ({
  PluginLoadTimesModal: class MockPluginLoadTimesModal {
    public open(): void {
      mockOpen();
    }
  }
}));

interface Context {
  readonly component: PluginLoadTimesComponent;
  readonly pluginLoadTimes: PluginLoadTimes;
  readonly runLayoutReady: () => Promise<void>;
  readonly showNotice: Mock<PluginNoticeComponent['showNotice']>;
}

interface CreateContextOptions {
  readonly historyWriter?: null | StartupHistoryWriter;
  readonly isLayoutReady?: boolean;
  readonly settings?: Record<string, unknown>;
  readonly shouldUseDefaultClock?: boolean;
  readonly startupCpuProfilePath?: Promise<null | string>;
  readonly stat?: (path: string) => Promise<null | TestStat>;
  readonly systemTemporaryFolder?: string;
}

interface RecordingWriter extends StartupHistoryWriter {
  readonly lines: string[];
}

interface TestStat {
  readonly size: number;
}

async function createContext(options: CreateContextOptions = {}): Promise<Context> {
  const layoutReadyCallbacks: (() => void)[] = [];
  const app = {
    appId: 'vault-id',
    plugins: {
      enabledPlugins: new Set(['alpha', 'beta', 'early', OWN_ID]),
      manifests: {
        // eslint-disable-next-line unicorn/name-replacements -- Obsidian's `PluginManifest.dir`.
        alpha: { ...createManifest('alpha', 'Alpha'), dir: '.obsidian/plugins/alpha' },
        beta: createManifest('beta', 'Beta'),
        early: createManifest('early', 'Early')
      },
      plugins: { early: {}, [OWN_ID]: {} }
    },
    vault: {
      adapter: { stat: options.stat ?? ((path: string): Promise<null | TestStat> => Promise.resolve(path === '.obsidian/plugins/alpha/main.js' ? { size: 2048 } : null)) },
      getName: (): string => 'Test vault'
    },
    workspace: {
      layoutReady: options.isLayoutReady ?? false,
      onLayoutReady: (callback: () => void): void => {
        layoutReadyCallbacks.push(callback);
      }
    }
  };

  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: {
      loadData: vi.fn().mockResolvedValue(options.settings ?? { shouldMeasurePluginLoadTimes: true }),
      saveData: vi.fn().mockResolvedValue(undefined)
    },
    pluginEventSource: strictProxy<PluginEventSource>({ offref: vi.fn(), on: vi.fn().mockReturnValue({}) })
  });
  await pluginSettingsComponent.loadWithPromises();

  const pluginLoadTimes = new PluginLoadTimes();
  if (options.startupCpuProfilePath) {
    pluginLoadTimes.setStartupCpuProfilePath(options.startupCpuProfilePath);
  }
  const showNotice = vi.fn<PluginNoticeComponent['showNotice']>();
  const component = new PluginLoadTimesComponent({
    app: castTo<App>(app),
    ...(('historyWriter' in options) && { historyWriter: options.historyWriter }),
    logsComponent: new LogsComponent({
      app: castTo<App>(app),
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({}),
      pluginSettingsComponent,
      systemTemporaryFolder: options.systemTemporaryFolder ?? tmpdir()
    }),
    ...(!options.shouldUseDefaultClock && { now: (): number => LAYOUT_READY_MS }),
    pluginId: OWN_ID,
    pluginLoadTimes,
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice }),
    pluginSettingsComponent
  });
  component.load();

  return {
    component,
    pluginLoadTimes,
    runLayoutReady: async (): Promise<void> => {
      for (const callback of layoutReadyCallbacks) {
        callback();
      }
      await waitForAllAsyncOperations();
    },
    showNotice
  };
}

function createManifest(id: string, name: string): PluginManifest {
  return { author: 'test', description: '', id, minAppVersion: '0.0.0', name, version: '1.0.0' };
}

function createWriter(): RecordingWriter {
  const lines: string[] = [];
  return {
    append(line: string): void {
      lines.push(line);
    },
    getFilePath: (): string => '/diagnostics/startup-history.jsonl',
    lines,
    read: (): string => lines.join('')
  };
}

function getNotice(showNotice: Context['showNotice']): DocumentFragment {
  return castTo<DocumentFragment>(showNotice.mock.calls[0]?.[0]);
}

function recordStartup(pluginLoadTimes: PluginLoadTimes): void {
  pluginLoadTimes.record({ evaluationTimeInMilliseconds: 4, isStartup: true, loadTimeInMilliseconds: 10, pluginId: 'alpha', timestamp: 0 });
  pluginLoadTimes.record({ evaluationTimeInMilliseconds: null, isStartup: true, loadTimeInMilliseconds: 30, pluginId: 'beta', timestamp: 0 });
  pluginLoadTimes.record({ evaluationTimeInMilliseconds: null, isStartup: false, loadTimeInMilliseconds: 99, pluginId: 'later', timestamp: 0 });
  pluginLoadTimes.addAppliedStartupDelay(100);
}

describe('PluginLoadTimesComponent', () => {
  let isSavedIsDesktop: boolean;

  beforeEach(() => {
    isSavedIsDesktop = Platform.isDesktop;
    mockOpen.mockClear();
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isSavedIsDesktop });
  });

  it('should report the startup at layout ready: a notice, the report and a history line', async () => {
    const writer = createWriter();
    const { component, pluginLoadTimes, runLayoutReady, showNotice } = await createContext({ historyWriter: writer });
    recordStartup(pluginLoadTimes);

    expect(component.getLatestStartupReport()).toBeNull();
    await runLayoutReady();

    const report = component.getLatestStartupReport();
    expect(report?.plugins.map((plugin) => plugin.name)).toEqual(['Beta', 'Alpha']);
    expect(report?.pluginsNotMeasured).toEqual([{ id: 'early', name: 'Early' }]);
    expect(report?.timeToLayoutReadyInMilliseconds).toBe(LAYOUT_READY_MS);
    expect(report?.appliedDelayInMilliseconds).toBe(100);
    expect(report?.enabledPluginCount).toBe(4);
    expect(report?.plugins.map((plugin) => plugin.mainJsSizeInBytes)).toEqual([null, 2048]);
    expect(report?.plugins[1]).toMatchObject({ evaluationTimeInMilliseconds: 4, onloadTimeInMilliseconds: 6 });

    expect(writer.lines).toHaveLength(1);
    expect(JSON.parse(writer.lines[0] ?? '')).toMatchObject({ pluginsTotalInMilliseconds: 40, timeToLayoutReadyInMilliseconds: LAYOUT_READY_MS });
    expect(component.getHistoryFilePath()).toBe('/diagnostics/startup-history.jsonl');
    expect(component.getPluginLoadTimeStatistics()?.map((plugin) => [plugin.id, plugin.loadTimes.median])).toEqual([['beta', 30], ['alpha', 10]]);

    const notice = getNotice(showNotice);
    expect(notice.textContent).toBe('Layout ready after 2500 ms; 2 plugins loaded in 40 ms.Slowest: Beta (30 ms), Alpha (10 ms).');
    const button = showNotice.mock.calls[0]?.[1]?.buttons?.[0];
    expect(button?.text).toBe('Show all');
    await button?.onClick();
    expect(mockOpen).toHaveBeenCalledOnce();
  });

  it('should report a profiled startup with the measurement off, linking its CPU profile from the history line', async () => {
    const writer = createWriter();
    const { component, pluginLoadTimes, runLayoutReady } = await createContext({
      historyWriter: writer,
      settings: { shouldMeasurePluginLoadTimes: false },
      startupCpuProfilePath: Promise.resolve('/diagnostics/startup-cpu-profile.cpuprofile')
    });
    recordStartup(pluginLoadTimes);
    await runLayoutReady();

    expect(component.getLatestStartupReport()?.cpuProfilePath).toBe('/diagnostics/startup-cpu-profile.cpuprofile');
    expect(JSON.parse(writer.lines[0] ?? '')).toMatchObject({ cpuProfilePath: '/diagnostics/startup-cpu-profile.cpuprofile' });
  });

  it('should write no CPU profile path for a startup that was not profiled', async () => {
    const writer = createWriter();
    const { component, runLayoutReady } = await createContext({ historyWriter: writer });
    await runLayoutReady();

    expect(component.getLatestStartupReport()?.cpuProfilePath).toBeNull();
    expect(JSON.parse(writer.lines[0] ?? '')).toMatchObject({ cpuProfilePath: null });
  });

  it('should leave the slowest line out when no plugin was measured', async () => {
    const { runLayoutReady, showNotice } = await createContext({ historyWriter: null });
    await runLayoutReady();
    expect(getNotice(showNotice).textContent).toBe('Layout ready after 2500 ms; 0 plugins loaded in 0 ms.');
  });

  it('should report nothing while off, after layout ready, or once unloaded', async () => {
    const off = await createContext({ historyWriter: null, settings: {} });
    await off.runLayoutReady();
    expect(off.showNotice).not.toHaveBeenCalled();

    const late = await createContext({ historyWriter: null, isLayoutReady: true });
    await late.runLayoutReady();
    expect(late.showNotice).not.toHaveBeenCalled();

    const unloaded = await createContext({ historyWriter: null });
    unloaded.component.unload();
    await unloaded.runLayoutReady();
    expect(unloaded.showNotice).not.toHaveBeenCalled();
    expect(unloaded.component.getLatestStartupReport()).toBeNull();
  });

  it('should log a history write that fails and still report the startup', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const writer = createWriter();
    const { runLayoutReady, showNotice } = await createContext({
      historyWriter: {
        append(): void {
          throw new Error('disk full');
        },
        getFilePath: writer.getFilePath,
        read: writer.read
      }
    });

    await runLayoutReady();
    expect(consoleError).toHaveBeenCalledWith('Could not write the startup history', expect.objectContaining({ filePath: '/diagnostics/startup-history.jsonl' }));
    expect(showNotice).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it('should append to the history file in the logs folder on desktop', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: true });
    const folder = mkdtempSync(join(tmpdir(), 'plugin-load-times-'));
    try {
      const first = await createContext({ settings: { shouldMeasurePluginLoadTimes: true }, systemTemporaryFolder: folder });
      recordStartup(first.pluginLoadTimes);
      expect(first.component.getPluginLoadTimeStatistics()).toEqual([]);
      await first.runLayoutReady();
      const second = await createContext({ settings: { shouldMeasurePluginLoadTimes: true }, systemTemporaryFolder: folder });
      await second.runLayoutReady();

      const filePath = join(folder, 'obsidian-advanced-debug-mode', 'Test vault-vault-id', 'startup', 'startup-history.jsonl');
      expect(first.component.getHistoryFilePath()).toBe(filePath);
      const lines = readFileSync(filePath, 'utf-8').split('\n');
      expect(lines).toHaveLength(3);
      expect(lines[2]).toBe('');
      expect(JSON.parse(lines[0] ?? '')).toMatchObject({ pluginsTotalInMilliseconds: 40 });
      expect(JSON.parse(lines[1] ?? '')).toMatchObject({ pluginsTotalInMilliseconds: 0 });
      expect(second.component.getPluginLoadTimeStatistics()?.map((plugin) => plugin.id)).toEqual(['beta', 'alpha']);
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it('should write no history while the logs are off, and still report the startup', async () => {
    const writer = createWriter();
    const { component, runLayoutReady } = await createContext({ historyWriter: writer, settings: { shouldKeepLogs: false, shouldMeasurePluginLoadTimes: true } });
    await runLayoutReady();
    expect(writer.lines).toEqual([]);
    expect(component.getLatestStartupReport()).not.toBeNull();
  });

  it('should write no history on mobile', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    const { component, runLayoutReady } = await createContext();
    await runLayoutReady();
    expect(component.getHistoryFilePath()).toBeNull();
    expect(component.getLatestStartupReport()).not.toBeNull();
  });

  it('should name a plugin by its manifest, or by its id when it has none', async () => {
    const { component } = await createContext({ historyWriter: null });
    expect(component.getPluginName('alpha')).toBe('Alpha');
    expect(component.getPluginName('missing')).toBe('missing');
    expect(component.getPluginLoadTimes()).toBeInstanceOf(PluginLoadTimes);
  });

  it('should take the time to layout ready from performance.now() by default', async () => {
    const before = performance.now();
    const { component, pluginLoadTimes, runLayoutReady } = await createContext({ historyWriter: null, shouldUseDefaultClock: true });
    pluginLoadTimes.record({ evaluationTimeInMilliseconds: null, isStartup: true, loadTimeInMilliseconds: 1, pluginId: 'no-manifest', timestamp: 0 });
    await runLayoutReady();
    const report = component.getLatestStartupReport();
    expect(report?.timeToLayoutReadyInMilliseconds).toBeGreaterThanOrEqual(before);
    expect(report?.plugins.map((plugin) => plugin.name)).toEqual(['no-manifest']);
  });

  it('should name the platform in the report', async () => {
    const flags = ['isAndroidApp', 'isIosApp', 'isWin', 'isMacOS', 'isLinux', 'isMobile'] as const;
    const saved = flags.map((flag) => Platform[flag]);
    try {
      const cases: [readonly (typeof flags[number])[], string][] = [
        [['isAndroidApp', 'isMobile'], 'android'],
        [['isIosApp', 'isMobile'], 'ios'],
        [['isWin'], 'windows'],
        [['isMacOS'], 'macos'],
        [['isLinux'], 'linux'],
        [['isMobile'], 'mobile'],
        [[], 'desktop']
      ];
      for (const [onFlags, platform] of cases) {
        for (const flag of flags) {
          Object.defineProperty(Platform, flag, { configurable: true, value: onFlags.includes(flag) });
        }
        const { component, runLayoutReady } = await createContext({ historyWriter: null });
        await runLayoutReady();
        expect(component.getLatestStartupReport()?.platform).toBe(platform);
      }
    } finally {
      for (const [index, flag] of flags.entries()) {
        Object.defineProperty(Platform, flag, { configurable: true, value: saved[index] });
      }
    }
  });

  it('should log a main.js size it cannot read and report the plugin without it', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, pluginLoadTimes, runLayoutReady } = await createContext({
      historyWriter: null,
      stat: (): Promise<null> => Promise.reject(new Error('gone'))
    });
    recordStartup(pluginLoadTimes);
    await runLayoutReady();
    expect(consoleError).toHaveBeenCalledWith('Could not read the main.js size', expect.objectContaining({ pluginId: 'alpha' }));
    expect(component.getLatestStartupReport()?.plugins.map((plugin) => plugin.mainJsSizeInBytes)).toEqual([null, null]);
    consoleError.mockRestore();
  });

  it('should report nothing when unloaded while the main.js sizes are read', async () => {
    let component: null | PluginLoadTimesComponent = null;
    const context = await createContext({
      historyWriter: null,
      stat: (): Promise<null> => {
        component?.unload();
        return Promise.resolve(null);
      }
    });
    component = context.component;
    recordStartup(context.pluginLoadTimes);
    await context.runLayoutReady();
    expect(context.showNotice).not.toHaveBeenCalled();
    expect(context.component.getLatestStartupReport()).toBeNull();
  });

  it('should give no statistics without a history, and log a history it cannot read', async () => {
    const mobile = await createContext({ historyWriter: null });
    expect(mobile.component.getPluginLoadTimeStatistics()).toBeNull();

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const writer = createWriter();
    const unreadable = await createContext({
      historyWriter: {
        append: writer.append,
        getFilePath: writer.getFilePath,
        read(): string {
          throw new Error('locked');
        }
      }
    });
    expect(unreadable.component.getPluginLoadTimeStatistics()).toBeNull();
    expect(consoleError).toHaveBeenCalledWith('Could not read the startup history', expect.objectContaining({ filePath: '/diagnostics/startup-history.jsonl' }));
    consoleError.mockRestore();
  });

  it('should open the report modal', async () => {
    const { component } = await createContext({ historyWriter: null });
    component.openReport();
    expect(mockOpen).toHaveBeenCalledOnce();
  });
});
