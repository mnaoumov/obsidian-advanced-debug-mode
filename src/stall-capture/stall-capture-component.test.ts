import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type { App } from 'obsidian';
import type { Mock } from 'vitest';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import { join } from 'node:path';
import { Platform } from 'obsidian';
import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { PluginSettings } from '../settings/plugin-settings.ts';
import type {
  StallCaptureElectron,
  StallCaptureIpcRenderer,
  StallCaptureRuntime
} from './stall-capture-component.ts';
import type {
  StallWatchdogHandle,
  StallWatchdogOptions
} from './stall-watchdog-source.ts';

import { LogsComponent } from '../diagnostics/logs-component.ts';
import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { StallCaptureComponent } from './stall-capture-component.ts';
import { STALL_HEARTBEAT_CHANNEL } from './stall-capture.ts';
import { STALL_WATCHDOG_SOURCE } from './stall-watchdog-source.ts';

interface Harness {
  readonly component: StallCaptureComponent;
  readonly dispose: Mock<() => void>;
  readonly installStallWatchdog: Mock<(options: StallWatchdogOptions) => StallWatchdogHandle>;
  readonly listeners: Map<string, (...arguments_: unknown[]) => Promise<void>>;
  readonly rendererDebugger: MockDebugger;
  readonly runInThisContext: Mock<(code: string) => unknown>;
  readonly send: Mock<StallCaptureIpcRenderer['send']>;
}

interface HarnessOptions {
  // `default` leaves it out, so the component reads the window.
  readonly electron?: 'default' | null;
  readonly getRuntime?: null;
  // `default` leaves it out, so the component reads the window.
  readonly rendererDebugger?: 'default' | null;
  readonly sendCommand?: (method: string) => Promise<unknown>;
  readonly settings?: Partial<PluginSettings>;
}

interface MockDebugger extends RendererDebugger {
  readonly attach: Mock<(protocolVersion?: string) => void>;
  readonly detach: Mock<() => void>;
  readonly sendCommand: Mock<(method: string, commandParams?: object) => Promise<unknown>>;
}

interface WindowWithElectron {
  readonly electron?: unknown;
}

const WEB_CONTENTS = { id: 1 };

function createDebugger(sendCommand?: (method: string) => Promise<unknown>): MockDebugger {
  let isAttached = false;
  return {
    attach: vi.fn<(protocolVersion?: string) => void>(() => {
      isAttached = true;
    }),
    detach: vi.fn<() => void>(() => {
      isAttached = false;
    }),
    isAttached: () => isAttached,
    isDevToolsOpen: () => false,
    sendCommand: vi.fn<(method: string, commandParams?: object) => Promise<unknown>>(sendCommand ?? ((): Promise<unknown> => Promise.resolve({}))),
    sendCommandsForJson: () => Promise.resolve('[]')
  };
}

function createHarness(options: HarnessOptions = {}): Harness {
  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: { loadData: vi.fn().mockResolvedValue(null), saveData: vi.fn().mockResolvedValue(undefined) },
    pluginEventSource: strictProxy<PluginEventSource>({})
  });
  vi.spyOn(pluginSettingsComponent, 'settings', 'get').mockReturnValue({
    ...pluginSettingsComponent.defaultSettings,
    shouldCaptureStalls: true,
    ...options.settings
  });
  const listeners = new Map<string, (...arguments_: unknown[]) => Promise<void>>();
  const originalOn = castTo<(...arguments_: unknown[]) => unknown>(pluginSettingsComponent.on).bind(pluginSettingsComponent);
  vi.spyOn(pluginSettingsComponent, 'on').mockImplementation(castTo<PluginSettingsComponent['on']>((name: string, callback: (...arguments_: unknown[]) => Promise<void>) => {
    listeners.set(name, callback);
    return originalOn(name, callback);
  }));

  const dispose = vi.fn<() => void>();
  const installStallWatchdog = vi.fn<(options: StallWatchdogOptions) => StallWatchdogHandle>(() => ({ dispose }));
  const runInThisContext = vi.fn<(code: string) => unknown>(() => installStallWatchdog);
  const send = vi.fn<StallCaptureIpcRenderer['send']>();
  const electron: StallCaptureElectron = {
    ipcRenderer: { send },
    remote: {
      getCurrentWebContents: () => WEB_CONTENTS,
      require: (moduleName: string) => moduleName === 'node:vm' ? { runInThisContext } : null
    }
  };
  const rendererDebugger = createDebugger(options.sendCommand);
  const component = new StallCaptureComponent({
    ...(options.electron !== 'default' && { electron: options.electron === null ? null : electron }),
    ...(options.getRuntime !== null && {
      getRuntime: (): StallCaptureRuntime => ({
        // eslint-disable-next-line camelcase -- V8's own field names.
        getHeapStatistics: () => ({ heap_size_limit: 4000, total_heap_size: 2000, used_heap_size: 1000 }),
        logsFolder: '/logs'
      })
    }),
    logsComponent: new LogsComponent({
      app: strictProxy<App>({ appId: 'vault-id', vault: strictProxy<App['vault']>({ getName: () => 'Vault' }) }),
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({}),
      pluginSettingsComponent,
      systemTemporaryFolder: '/temp'
    }),
    pluginId: 'advanced-debug-mode',
    pluginSettingsComponent,
    ...(options.rendererDebugger !== 'default' && { rendererDebugger: options.rendererDebugger === null ? null : rendererDebugger })
  });
  return { component, dispose, installStallWatchdog, listeners, rendererDebugger, runInThisContext, send };
}

describe('StallCaptureComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should install the watchdog in the main process before enabling the debugger and send a heartbeat every second', async () => {
    vi.useFakeTimers();
    const { component, installStallWatchdog, rendererDebugger, runInThisContext, send } = createHarness({ settings: { stallThresholdInSeconds: 12 } });
    component.load();
    await component.whenStarted();

    expect(rendererDebugger.attach).toHaveBeenCalledExactlyOnceWith('1.3');
    expect(installStallWatchdog.mock.invocationCallOrder[0]).toBeLessThan(rendererDebugger.sendCommand.mock.invocationCallOrder[0] ?? 0);
    expect(rendererDebugger.sendCommand.mock.calls).toEqual([['Debugger.enable'], ['Debugger.setBreakpointsActive', { active: false }]]);
    expect(runInThisContext).toHaveBeenCalledExactlyOnceWith(STALL_WATCHDOG_SOURCE);
    expect(installStallWatchdog).toHaveBeenCalledExactlyOnceWith({
      healthFileName: 'health.json',
      heartbeatChannel: STALL_HEARTBEAT_CHANNEL,
      logsFolder: '/logs',
      memorySubfolder: 'memory',
      memoryTrailFileName: 'memory-trail.jsonl',
      ownPluginId: 'advanced-debug-mode',
      pauseTimeoutInMilliseconds: 5000,
      shouldKeepLogs: true,
      stallSubfolder: 'freezes',
      thresholdInMilliseconds: 12_000,
      webContents: WEB_CONTENTS
    });
    expect(component.isCapturing()).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith(STALL_HEARTBEAT_CHANNEL, {
      heapLimitBytes: 4000,
      time: new Date().toISOString(),
      totalHeapBytes: 2000,
      usedHeapBytes: 1000,
      usedPercent: 25
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(send).toHaveBeenCalledTimes(4);

    component.unload();
    await vi.advanceTimersByTimeAsync(3000);
    expect(send).toHaveBeenCalledTimes(4);
    expect(component.isCapturing()).toBe(false);
  });

  it('should stop the watchdog, disable the debugger and detach it on unload', async () => {
    const { component, dispose, rendererDebugger } = createHarness();
    component.load();
    await component.whenStarted();
    component.unload();
    await vi.waitFor(() => {
      expect(rendererDebugger.detach).toHaveBeenCalledOnce();
    });
    expect(dispose).toHaveBeenCalledOnce();
    expect(rendererDebugger.sendCommand).toHaveBeenLastCalledWith('Debugger.disable');
  });

  it('should do nothing while the setting is off', async () => {
    const { component, rendererDebugger, runInThisContext } = createHarness({ settings: { shouldCaptureStalls: false } });
    component.load();
    await component.whenStarted();
    expect(rendererDebugger.attach).not.toHaveBeenCalled();
    expect(runInThisContext).not.toHaveBeenCalled();
    component.unload();
  });

  it('should do nothing without Electron, a debugger or a logs folder', async () => {
    for (const options of [{ electron: null }, { rendererDebugger: null }] as const) {
      const { component, runInThisContext } = createHarness(options);
      component.load();
      await component.whenStarted();
      expect(runInThisContext).not.toHaveBeenCalled();
      component.unload();
    }

    const isDesktop = Platform.isDesktop;
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    try {
      const { component, runInThisContext } = createHarness({ getRuntime: null });
      component.load();
      await component.whenStarted();
      expect(runInThisContext).not.toHaveBeenCalled();
      component.unload();
    } finally {
      Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isDesktop });
    }
  });

  it('should read the logs folder and the heap from Node.js on desktop', async () => {
    const isDesktop = Platform.isDesktop;
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: true });
    try {
      const { component, installStallWatchdog, send } = createHarness({ getRuntime: null });
      component.load();
      await component.whenStarted();
      expect(installStallWatchdog.mock.calls[0]?.[0].logsFolder).toBe(join('/temp', 'obsidian-advanced-debug-mode', 'Vault-vault-id'));
      expect(send.mock.calls[0]?.[1].usedHeapBytes).toBeGreaterThan(0);
      component.unload();
    } finally {
      Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isDesktop });
    }
  });

  it('should read Electron off the window by default', async () => {
    const send = vi.fn<StallCaptureIpcRenderer['send']>();
    const runInThisContext = vi.fn<(code: string) => unknown>(() => (): StallWatchdogHandle => ({ dispose: vi.fn() }));
    const windowWithElectron = castTo<WindowWithElectron>(window);
    const originalElectron = windowWithElectron.electron;
    try {
      Object.assign(windowWithElectron, { electron: { ipcRenderer: { send }, remote: { getCurrentWebContents: (): unknown => WEB_CONTENTS, require: (): unknown => ({ runInThisContext }) } } });
      const withElectron = createHarness({ electron: 'default' });
      withElectron.component.load();
      await withElectron.component.whenStarted();
      expect(send).toHaveBeenCalledWith(STALL_HEARTBEAT_CHANNEL, expect.any(Object));
      withElectron.component.unload();

      Object.assign(windowWithElectron, { electron: { remote: {} } });
      const withoutIpc = createHarness({ electron: 'default' });
      withoutIpc.component.load();
      await withoutIpc.component.whenStarted();
      expect(withoutIpc.component.isCapturing()).toBe(false);
      withoutIpc.component.unload();
    } finally {
      Object.assign(windowWithElectron, { electron: originalElectron });
    }
  });

  it('should read the main window\'s debugger by default', async () => {
    const { component, runInThisContext } = createHarness({ rendererDebugger: 'default' });
    component.load();
    await component.whenStarted();
    // The jsdom window has no Electron, so there is no debugger to attach.
    expect(runInThisContext).not.toHaveBeenCalled();
    component.unload();
  });

  it('should release the debugger when it cannot be enabled', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, dispose, rendererDebugger } = createHarness({
      sendCommand: (): Promise<unknown> => Promise.reject(new Error('refused'))
    });
    component.load();
    await component.whenStarted();
    expect(dispose).toHaveBeenCalledOnce();
    expect(component.isCapturing()).toBe(false);
    expect(rendererDebugger.detach).toHaveBeenCalledOnce();
    expect(consoleError).toHaveBeenCalledWith('Could not enable the debugger for the stall capture', expect.any(Error));
    component.unload();
  });

  it('should release the debugger, never enabled, when the watchdog cannot be installed', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, rendererDebugger, runInThisContext } = createHarness();
    runInThisContext.mockImplementation(() => {
      throw new Error('no remote');
    });
    component.load();
    await component.whenStarted();
    expect(component.isCapturing()).toBe(false);
    expect(rendererDebugger.sendCommand).not.toHaveBeenCalled();
    expect(rendererDebugger.detach).toHaveBeenCalledOnce();
    expect(consoleError).toHaveBeenCalledWith('Could not install the stall watchdog in the main process', expect.any(Error));
    component.unload();
  });

  it('should stand down when unloaded while the debugger was being enabled', async () => {
    const { component, dispose, rendererDebugger, send } = createHarness();
    component.load();
    component.unload();
    await component.whenStarted();
    expect(dispose).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(rendererDebugger.sendCommand).toHaveBeenLastCalledWith('Debugger.disable');
    expect(rendererDebugger.detach).toHaveBeenCalledOnce();
  });

  it('should log a watchdog that cannot be stopped', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, dispose } = createHarness();
    dispose.mockImplementation(() => {
      throw new Error('renderer gone');
    });
    component.load();
    await component.whenStarted();
    component.unload();
    expect(consoleError).toHaveBeenCalledWith('Could not stop the stall watchdog', expect.any(Error));
  });

  it('should leave the debugger alone on unload when it was detached meanwhile', async () => {
    const { component, rendererDebugger } = createHarness();
    component.load();
    await component.whenStarted();
    rendererDebugger.detach();
    rendererDebugger.sendCommand.mockClear();
    component.unload();
    await vi.waitFor(() => {
      expect(rendererDebugger.isAttached()).toBe(false);
    });
    expect(rendererDebugger.sendCommand).not.toHaveBeenCalled();
  });

  it('should treat a failed disable as detached', async () => {
    const { component, rendererDebugger } = createHarness();
    component.load();
    await component.whenStarted();
    rendererDebugger.sendCommand.mockRejectedValue(new Error('detached'));
    component.unload();
    await vi.waitFor(() => {
      expect(rendererDebugger.detach).toHaveBeenCalledOnce();
    });
  });

  it('should reinstall on a settings save and a later settings load, but not on the initial load', async () => {
    const { component, dispose, installStallWatchdog, listeners } = createHarness();
    component.load();
    await component.whenStarted();
    expect(installStallWatchdog).toHaveBeenCalledOnce();

    await listeners.get('loadSettings')?.({}, true);
    expect(installStallWatchdog).toHaveBeenCalledOnce();
    await listeners.get('loadSettings')?.({}, false);
    expect(installStallWatchdog).toHaveBeenCalledTimes(2);
    await listeners.get('saveSettings')?.();
    expect(installStallWatchdog).toHaveBeenCalledTimes(3);
    expect(dispose).toHaveBeenCalledTimes(2);
    component.unload();
  });
});
