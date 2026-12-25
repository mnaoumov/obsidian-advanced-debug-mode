import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type {
  App,
  Command
} from 'obsidian';
import type { Mock } from 'vitest';

import { neverEnds } from '@mnaoumov/typescript-lib/async';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  mkdtempSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Component,
  Platform
} from 'obsidian';
import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type {
  FreezeProfilerComponent,
  FreezeProfilerHost
} from '../freeze-profiler/freeze-profiler-component.ts';
import type { PluginSettings } from '../settings/plugin-settings.ts';
import type {
  FreezeTrailWriter,
  ObservedPerformanceEntry,
  PerformanceObserverApi
} from './freeze-monitor-component.ts';

import { LogsComponent } from '../diagnostics/logs-component.ts';
import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { FreezeHistoryModal } from './freeze-history-modal.ts';
import { FreezeMonitorComponent } from './freeze-monitor-component.ts';
import { FreezeEntryType } from './freeze-monitor.ts';

const START_TIME = Date.UTC(2026, 11, 8, 12, 0, 0);
const PERFORMANCE_NOW = 10_000;

interface FakeEntryList {
  readonly getEntries: () => unknown[];
}

interface Harness {
  readonly appendedLines: string[];
  readonly commands: MockCommands;
  readonly component: FreezeMonitorComponent;
  readonly disconnect: Mock;
  // To the observer of a type, the first one observed when left out.
  readonly emit: (entries: readonly ObservedPerformanceEntry[], entryType?: FreezeEntryType) => void;
  readonly executeCommandMock: Mock<(command: Command) => boolean>;
  readonly observe: Mock;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // Hides or shows the window at a time on the clock of `performance.now()`.
  readonly setHidden: (isHidden: boolean, performanceNow: number) => void;
  readonly statusBarItem: HTMLElement;
}

interface HarnessOptions {
  readonly createFreezeProfiler?: (host: FreezeProfilerHost) => FreezeProfilerComponent;
  // `false` is a platform with no Node.js, which runs no heartbeat.
  readonly hasProcessorTime?: boolean;
  // `default` leaves the trail writer out, so the component builds its own.
  readonly isDefaultTrailWriter?: boolean;
  readonly settings?: Partial<PluginSettings>;
  readonly supportedEntryTypes?: readonly string[];
  readonly systemTemporaryFolder?: string;
  readonly trailWriter?: FreezeTrailWriter | null;
}

interface MockCommands {
  readonly executeCommand: Mock<(command: Command) => boolean>;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: { loadData: vi.fn().mockResolvedValue(null), saveData: vi.fn().mockResolvedValue(undefined) },
    pluginEventSource: strictProxy<PluginEventSource>({})
  });
  vi.spyOn(pluginSettingsComponent, 'settings', 'get').mockReturnValue({
    ...pluginSettingsComponent.defaultSettings,
    shouldMonitorFreezes: true,
    ...options.settings
  });

  const appendedLines: string[] = [];
  const trailWriter = options.trailWriter === undefined
    ? {
      append: (line: string): void => {
        appendedLines.push(line);
      },
      getFilePath: (): string => '/tmp/freeze-trail.jsonl'
    }
    : options.trailWriter;

  const callbacks = new Map<string | undefined, (entries: readonly ObservedPerformanceEntry[]) => void>();
  const observe = vi.fn();
  const disconnect = vi.fn();
  const performanceObserverApi: PerformanceObserverApi = {
    create: (observerCallback) => {
      return {
        disconnect,
        observe: (observeOptions): void => {
          callbacks.set(observeOptions.type, observerCallback);
          observe(observeOptions);
        }
      };
    },
    supportedEntryTypes: options.supportedEntryTypes ?? ['long-animation-frame', 'longtask']
  };

  // Like Obsidian's own: runs the callback and drops what it returns.
  const commands: MockCommands = {
    executeCommand: vi.fn<(command: Command) => boolean>((command) => {
      command.callback?.();
      return true;
    })
  };
  const statusBarItem = createDiv();
  document.body.append(statusBarItem);
  const targetDocument = document.implementation.createHTMLDocument();
  // Jsdom takes a document with no window for a hidden one.
  Object.defineProperty(targetDocument, 'hidden', { configurable: true, value: false });
  let performanceNow = PERFORMANCE_NOW;
  const app = castTo<App>({ appId: 'vault-id', commands, plugins: { manifests: { known: { name: 'Known' } } }, vault: { getName: (): string => 'Vault' } });
  const component = new FreezeMonitorComponent({
    addStatusBarItem: (): HTMLElement => statusBarItem,
    app,
    ...(options.createFreezeProfiler && { createFreezeProfiler: options.createFreezeProfiler }),
    // Always busy, so every late beat is a freeze.
    getProcessorTimeInMilliseconds: options.hasProcessorTime === false ? null : (): number => performanceNow,
    logsComponent: new LogsComponent({
      app,
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({}),
      pluginSettingsComponent,
      systemTemporaryFolder: options.systemTemporaryFolder ?? tmpdir()
    }),
    now: (): number => START_TIME,
    performanceNow: (): number => performanceNow,
    performanceObserverApi,
    pluginSettingsComponent,
    targetDocument,
    ...(!options.isDefaultTrailWriter && { trailWriter })
  });

  return {
    appendedLines,
    commands,
    component,
    disconnect,
    emit: (entries, entryType): void => {
      const callback = entryType === undefined ? [...callbacks.values()][0] : callbacks.get(entryType);
      callback?.(entries);
    },
    executeCommandMock: commands.executeCommand,
    observe,
    pluginSettingsComponent,
    setHidden: (isHidden, time): void => {
      Object.defineProperty(targetDocument, 'hidden', { configurable: true, value: isHidden });
      performanceNow = time;
      targetDocument.dispatchEvent(new Event('visibilitychange'));
    },
    statusBarItem
  };
}

describe('FreezeMonitorComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.empty();
  });

  it('should do nothing while the monitor is off', () => {
    const { component, observe, statusBarItem } = createHarness({ settings: { shouldMonitorFreezes: false } });

    component.load();

    expect(observe).not.toHaveBeenCalled();
    expect(statusBarItem.textContent).toBe('');
    expect(component.getObservedEntryTypes()).toEqual([]);
    component.unload();
  });

  it('should observe long animation frames, record a freeze over the threshold and write the trail', () => {
    const harness = createHarness();
    const { appendedLines, commands, component, disconnect, emit, observe, statusBarItem } = harness;

    component.load();
    expect(observe).toHaveBeenCalledWith({ type: 'long-animation-frame' });
    expect(component.getObservedEntryTypes()).toEqual([FreezeEntryType.LongAnimationFrame, FreezeEntryType.Heartbeat]);
    expect(statusBarItem.textContent).toBe('Freezes: 0');
    expect(statusBarItem.hasClass('advanced-debug-mode-freeze-status')).toBe(true);

    commands.executeCommand(castTo<Command>({ callback: vi.fn(), id: 'app:reload' }));
    expect(harness.executeCommandMock).toHaveBeenCalledOnce();

    emit([
      { blockingDuration: 50, duration: 120, scripts: [], startTime: 100 },
      { blockingDuration: 250, duration: 300, scripts: [{ duration: 300, invoker: 'i', sourceURL: 'plugin:known' }], startTime: 2000 }
    ]);

    expect(component.getHistory()).toHaveLength(1);
    expect(component.getHistory()[0]).toMatchObject({
      activity: 'command app:reload ended 0s ago (ran 0s)',
      durationInMilliseconds: 300,
      timestamp: START_TIME - PERFORMANCE_NOW + 2000
    });
    expect(statusBarItem.textContent).toBe('Freezes: 1, longest 300 ms');
    expect(appendedLines).toHaveLength(1);
    expect(JSON.parse(appendedLines[0] ?? '')).toMatchObject({ attributions: [{ source: 'Known (known)' }] });
    expect(component.getTrailFilePath()).toBe('/tmp/freeze-trail.jsonl');

    component.unload();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(statusBarItem.isConnected).toBe(false);
    expect(component.getObservedEntryTypes()).toEqual([]);
  });

  it('should record a freeze of a hidden window from the heartbeat, and never observe long tasks beside frames', () => {
    const { appendedLines, component, observe, setHidden } = createHarness();

    component.load();
    expect(observe.mock.calls).toEqual([[{ type: 'long-animation-frame' }]]);

    setHidden(true, 1000);
    // The window was blocked until it was shown: late by 500 ms past the interval.
    setHidden(false, 1550);
    // Late, but under the threshold.
    setHidden(true, 2000);
    setHidden(false, 2150);
    expect(component.getHistory().map((record) => [record.entryType, record.durationInMilliseconds])).toEqual([[FreezeEntryType.Heartbeat, 500]]);
    expect(JSON.parse(appendedLines[0] ?? '')).toMatchObject({ attributions: [{ source: 'Not attributed' }], durationInMilliseconds: 500, entryType: 'heartbeat' });
    component.unload();
  });

  it('should run no heartbeat off the desktop app', () => {
    const { component, setHidden } = createHarness({ hasProcessorTime: false });

    component.load();
    expect(component.getObservedEntryTypes()).toEqual([FreezeEntryType.LongAnimationFrame]);
    setHidden(true, 1000);
    setHidden(false, 1550);
    expect(component.getHistory()).toEqual([]);
    component.unload();
  });

  it('should fall back to long tasks', () => {
    const { component, emit, observe } = createHarness({ supportedEntryTypes: ['longtask'] });

    component.load();
    expect(observe).toHaveBeenCalledWith({ type: 'longtask' });
    emit([{ duration: 400, scripts: [], startTime: 0 }]);
    expect(component.getHistory()[0]).toMatchObject({ blockingDurationInMilliseconds: 350, entryType: FreezeEntryType.LongTask });
    component.unload();
  });

  it('should record nothing where neither entry type is reported (iOS)', () => {
    const { component, observe, statusBarItem } = createHarness({ supportedEntryTypes: [] });

    component.load();
    expect(observe).not.toHaveBeenCalled();
    expect(component.getObservedEntryTypes()).toEqual([]);
    expect(statusBarItem.textContent).toBe('Freezes: 0');
    component.unload();
  });

  it('should not write the trail when it is off or there is no writer', () => {
    const off = createHarness({ settings: { shouldKeepLogs: false } });
    off.component.load();
    off.emit([{ duration: 400, scripts: [], startTime: 0 }]);
    expect(off.appendedLines).toEqual([]);
    expect(off.component.getHistory()).toHaveLength(1);
    expect(off.component.getTrailFilePath()).toBeNull();
    off.component.unload();

    const none = createHarness({ trailWriter: null });
    none.component.load();
    none.emit([{ duration: 400, scripts: [], startTime: 0 }]);
    expect(none.component.getHistory()).toHaveLength(1);
    expect(none.component.getTrailFilePath()).toBeNull();
    none.component.unload();
  });

  it('should log a trail failure once and keep recording', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, emit } = createHarness({
      trailWriter: {
        append: (): void => {
          throw new Error('disk full');
        },
        getFilePath: (): string => '/tmp/freeze-trail.jsonl'
      }
    });

    component.load();
    emit([{ duration: 400, scripts: [], startTime: 0 }]);
    // An entry with no `scripts` and no `blockingDuration` reads as none.
    emit([{ duration: 500, startTime: 0 }]);
    expect(error).toHaveBeenCalledOnce();
    expect(component.getHistory()).toHaveLength(2);
    component.unload();
  });

  it('should run the freeze profiler as a child while it is on, keeping one instance across reloads', () => {
    const freezeProfiler = new Component();
    const createFreezeProfiler = vi.fn(() => castTo<FreezeProfilerComponent>(freezeProfiler));
    const { component } = createHarness({ createFreezeProfiler });

    expect(component.getFreezeProfiler()).toBeNull();
    component.load();
    expect(createFreezeProfiler).toHaveBeenCalledWith(component);
    expect(component.getFreezeProfiler()).toBe(freezeProfiler);
    component.unload();
    expect(component.getFreezeProfiler()).toBeNull();
    component.load();
    expect(createFreezeProfiler).toHaveBeenCalledOnce();
    expect(component.getFreezeProfiler()).toBe(freezeProfiler);
    component.unload();

    const off = createHarness({ createFreezeProfiler, settings: { shouldProfileFreezes: false } });
    off.component.load();
    expect(off.component.getFreezeProfiler()).toBeNull();
    off.component.unload();
  });

  it('should give the last command as the activity, and nothing before one', () => {
    const { commands, component } = createHarness();
    component.load();
    expect(component.getActivity()).toBe('');
    commands.executeCommand(castTo<Command>({ callback: neverEnds, id: 'app:reload' }));
    expect(component.getActivity()).toBe('command app:reload running 0s');
    component.unload();
  });

  it('should write the trail into the logs folder on desktop, and nowhere off it', () => {
    const folder = mkdtempSync(join(tmpdir(), 'freeze-trail-test-'));
    try {
      const { component, emit } = createHarness({ isDefaultTrailWriter: true, systemTemporaryFolder: folder });
      component.load();
      emit([{ duration: 400, scripts: [], startTime: 0 }]);
      const filePath = join(folder, 'obsidian-advanced-debug-mode', 'Vault-vault-id', 'freezes', 'freeze-trail.jsonl');
      expect(component.getTrailFilePath()).toBe(filePath);
      expect(JSON.parse(readFileSync(filePath, 'utf-8'))).toMatchObject({ durationInMilliseconds: 400 });
      component.unload();
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }

    const isDesktop = Platform.isDesktop;
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    try {
      const { component } = createHarness({ isDefaultTrailWriter: true });
      expect(component.getTrailFilePath()).toBeNull();
    } finally {
      Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isDesktop });
    }
  });

  it('should open the history from the status bar', () => {
    const open = vi.spyOn(FreezeHistoryModal.prototype, 'open').mockImplementation(() => undefined);
    const { component, statusBarItem } = createHarness();
    component.load();
    statusBarItem.click();
    expect(open).toHaveBeenCalledOnce();
    component.unload();
  });

  it('should reload on a settings save and a later settings load, but not on the initial load', async () => {
    const { component, observe, pluginSettingsComponent } = createHarness();
    const listeners = new Map<string, (...arguments_: unknown[]) => Promise<void>>();
    const originalOn = castTo<(...arguments_: unknown[]) => unknown>(pluginSettingsComponent.on).bind(pluginSettingsComponent);
    vi.spyOn(pluginSettingsComponent, 'on').mockImplementation(castTo<PluginSettingsComponent['on']>((name: string, callback: (...arguments_: unknown[]) => Promise<void>) => {
      listeners.set(name, callback);
      return originalOn(name, callback);
    }));
    component.load();
    expect(observe).toHaveBeenCalledOnce();

    await listeners.get('loadSettings')?.({}, true);
    expect(observe).toHaveBeenCalledOnce();
    await listeners.get('loadSettings')?.({}, false);
    expect(observe).toHaveBeenCalledTimes(2);
    await listeners.get('saveSettings')?.();
    expect(observe).toHaveBeenCalledTimes(3);
    component.unload();
  });

  it('should read the browser\'s PerformanceObserver and the clocks by default', () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    const observerCallbacks: ((list: FakeEntryList) => void)[] = [];
    class FakePerformanceObserver {
      public static readonly supportedEntryTypes = ['longtask'];
      public readonly disconnect = disconnect;
      public readonly observe = observe;
      public constructor(callback: (list: FakeEntryList) => void) {
        observerCallbacks.push(callback);
      }
    }
    vi.stubGlobal('PerformanceObserver', FakePerformanceObserver);
    try {
      const { pluginSettingsComponent } = createHarness();
      const component = new FreezeMonitorComponent({
        addStatusBarItem: (): HTMLElement => createDiv(),
        app: castTo<App>({ commands: { executeCommand: vi.fn() }, plugins: { manifests: {} } }),
        logsComponent: castTo<LogsComponent>({}),
        pluginSettingsComponent,
        trailWriter: null
      });
      component.load();
      expect(observe).toHaveBeenCalledWith({ type: 'longtask' });
      observerCallbacks[0]?.({ getEntries: () => [{ duration: 400, startTime: 0 }] });
      expect(component.getHistory()).toHaveLength(1);
      component.unload();
      expect(disconnect).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }

    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'PerformanceObserver');
    Reflect.deleteProperty(window, 'PerformanceObserver');
    try {
      const { pluginSettingsComponent } = createHarness();
      const withoutApi = new FreezeMonitorComponent({
        addStatusBarItem: (): HTMLElement => createDiv(),
        app: castTo<App>({ commands: { executeCommand: vi.fn() } }),
        logsComponent: castTo<LogsComponent>({}),
        pluginSettingsComponent,
        trailWriter: null
      });
      withoutApi.load();
      expect(withoutApi.getObservedEntryTypes()).toEqual([]);
      withoutApi.unload();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'PerformanceObserver', originalDescriptor);
      }
    }
  });

  it('should name a plugin by its manifest', () => {
    const { component } = createHarness();

    expect(component.getPluginName('known')).toBe('Known');
    expect(component.getPluginName('gone')).toBeNull();
  });
});
