import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type {
  App,
  PluginManifest
} from 'obsidian';
import type { Mock } from 'vitest';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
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
  readonly runLayoutReady: () => void;
  readonly showNotice: Mock<PluginNoticeComponent['showNotice']>;
}

interface CreateContextOptions {
  readonly historyWriter?: null | StartupHistoryWriter;
  readonly isLayoutReady?: boolean;
  readonly settings?: Record<string, unknown>;
  readonly shouldUseDefaultClock?: boolean;
}

interface RecordingWriter extends StartupHistoryWriter {
  readonly lines: string[];
}

async function createContext(options: CreateContextOptions = {}): Promise<Context> {
  const layoutReadyCallbacks: (() => void)[] = [];
  const app = {
    plugins: {
      enabledPlugins: new Set(['alpha', 'beta', 'early', OWN_ID]),
      manifests: {
        alpha: createManifest('alpha', 'Alpha'),
        beta: createManifest('beta', 'Beta'),
        early: createManifest('early', 'Early')
      },
      plugins: { early: {}, [OWN_ID]: {} }
    },
    vault: { getName: (): string => 'Test vault' },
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
  const showNotice = vi.fn<PluginNoticeComponent['showNotice']>();
  const component = new PluginLoadTimesComponent({
    app: castTo<App>(app),
    ...(('historyWriter' in options) && { historyWriter: options.historyWriter }),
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
    runLayoutReady: (): void => {
      for (const callback of layoutReadyCallbacks) {
        callback();
      }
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
    lines
  };
}

function getNotice(showNotice: Context['showNotice']): DocumentFragment {
  return castTo<DocumentFragment>(showNotice.mock.calls[0]?.[0]);
}

function recordStartup(pluginLoadTimes: PluginLoadTimes): void {
  pluginLoadTimes.record({ isStartup: true, loadTimeInMilliseconds: 10, pluginId: 'alpha', timestamp: 0 });
  pluginLoadTimes.record({ isStartup: true, loadTimeInMilliseconds: 30, pluginId: 'beta', timestamp: 0 });
  pluginLoadTimes.record({ isStartup: false, loadTimeInMilliseconds: 99, pluginId: 'later', timestamp: 0 });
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
    runLayoutReady();

    const report = component.getLatestStartupReport();
    expect(report?.plugins.map((plugin) => plugin.name)).toEqual(['Beta', 'Alpha']);
    expect(report?.pluginsNotMeasured).toEqual([{ id: 'early', name: 'Early' }]);
    expect(report?.timeToLayoutReadyInMilliseconds).toBe(LAYOUT_READY_MS);
    expect(report?.appliedDelayInMilliseconds).toBe(100);
    expect(report?.enabledPluginCount).toBe(4);

    expect(writer.lines).toHaveLength(1);
    expect(JSON.parse(writer.lines[0] ?? '')).toMatchObject({ pluginsTotalInMilliseconds: 40, timeToLayoutReadyInMilliseconds: LAYOUT_READY_MS });
    expect(component.getHistoryFilePath()).toBe('/diagnostics/startup-history.jsonl');

    const notice = getNotice(showNotice);
    expect(notice.textContent).toBe('Layout ready after 2500 ms; 2 plugins loaded in 40 ms.Slowest: Beta (30 ms), Alpha (10 ms).Show all');
    notice.querySelector('button')?.click();
    expect(mockOpen).toHaveBeenCalledOnce();
  });

  it('should leave the slowest line out when no plugin was measured', async () => {
    const { runLayoutReady, showNotice } = await createContext({ historyWriter: null });
    runLayoutReady();
    expect(getNotice(showNotice).textContent).toBe('Layout ready after 2500 ms; 0 plugins loaded in 0 ms.Show all');
  });

  it('should report nothing while off, after layout ready, or once unloaded', async () => {
    const off = await createContext({ historyWriter: null, settings: {} });
    off.runLayoutReady();
    expect(off.showNotice).not.toHaveBeenCalled();

    const late = await createContext({ historyWriter: null, isLayoutReady: true });
    late.runLayoutReady();
    expect(late.showNotice).not.toHaveBeenCalled();

    const unloaded = await createContext({ historyWriter: null });
    unloaded.component.unload();
    unloaded.runLayoutReady();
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
        getFilePath: writer.getFilePath
      }
    });

    runLayoutReady();
    expect(consoleError).toHaveBeenCalledWith('Could not write the startup history', expect.objectContaining({ filePath: '/diagnostics/startup-history.jsonl' }));
    expect(showNotice).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it('should append to the history file in the diagnostics folder on desktop', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: true });
    const folder = mkdtempSync(join(tmpdir(), 'plugin-load-times-'));
    try {
      const diagnosticsFolder = join(folder, 'nested');
      const first = await createContext({ settings: { memoryDiagnosticsFolder: diagnosticsFolder, shouldMeasurePluginLoadTimes: true } });
      recordStartup(first.pluginLoadTimes);
      first.runLayoutReady();
      const second = await createContext({ settings: { memoryDiagnosticsFolder: diagnosticsFolder, shouldMeasurePluginLoadTimes: true } });
      second.runLayoutReady();

      const filePath = join(diagnosticsFolder, 'startup-history.jsonl');
      expect(first.component.getHistoryFilePath()).toBe(filePath);
      const lines = readFileSync(filePath, 'utf-8').split('\n');
      expect(lines).toHaveLength(3);
      expect(lines[2]).toBe('');
      expect(JSON.parse(lines[0] ?? '')).toMatchObject({ pluginsTotalInMilliseconds: 40 });
      expect(JSON.parse(lines[1] ?? '')).toMatchObject({ pluginsTotalInMilliseconds: 0 });
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it('should write no history on mobile', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    const { component, runLayoutReady } = await createContext();
    runLayoutReady();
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
    pluginLoadTimes.record({ isStartup: true, loadTimeInMilliseconds: 1, pluginId: 'no-manifest', timestamp: 0 });
    runLayoutReady();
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
        runLayoutReady();
        expect(component.getLatestStartupReport()?.platform).toBe(platform);
      }
    } finally {
      for (const [index, flag] of flags.entries()) {
        Object.defineProperty(Platform, flag, { configurable: true, value: saved[index] });
      }
    }
  });

  it('should open the report modal', async () => {
    const { component } = await createContext({ historyWriter: null });
    component.openReport();
    expect(mockOpen).toHaveBeenCalledOnce();
  });
});
