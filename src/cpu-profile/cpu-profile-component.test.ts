import type {
  PluginNoticeComponent,
  PluginNoticeComponentShowNoticeOptions
} from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type { App } from 'obsidian';
import type { Mock } from 'vitest';

import { createNoticeButtons } from '@mnaoumov/obsidian-lib/notice-buttons';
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

import type {
  DebuggerCommand,
  RendererDebugger
} from '../diagnostics/renderer-debugger.ts';
import type { PluginSettings } from '../settings/plugin-settings.ts';
import type { CpuProfileWriter } from './cpu-profile-component.ts';
import type { CpuProfile } from './cpu-profile.ts';

import { LogsComponent } from '../diagnostics/logs-component.ts';
import { LogSubfolder } from '../diagnostics/logs.ts';
import { PluginLoadTimes } from '../plugin-load-times/plugin-load-times.ts';
import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { CpuProfileComponent } from './cpu-profile-component.ts';
import { CpuProfileModal } from './cpu-profile-modal.ts';

const PROFILE: CpuProfile = { endTime: 1000, nodes: [], startTime: 0 };
// 2 ms in the known plugin's code, then 1 ms in another plugin's.
const PLUGIN_PROFILE: CpuProfile = {
  endTime: 4000,
  nodes: [
    { callFrame: { functionName: '(root)', url: '' }, children: [2, 3], id: 1 },
    { callFrame: { functionName: 'onload', url: 'plugin:known' }, id: 2 },
    { callFrame: { functionName: 'onload', url: 'plugin:other' }, id: 3 }
  ],
  samples: [2, 2, 3],
  startTime: 0,
  timeDeltas: [1000, 1000, 1000]
};
const DURATION_IN_SECONDS = 5;
const MILLISECONDS_PER_SECOND = 1000;

interface CpuProfileComponentInternals {
  readonly setStartupProfileArmed: () => Promise<void>;
}

interface Harness {
  readonly component: CpuProfileComponent;
  readonly fireLayoutReady: () => void;
  readonly hide: Mock<() => void>;
  readonly noticeFragments: DocumentFragment[];
  readonly rendererDebugger: MockRendererDebugger;
  readonly settings: PluginSettings;
  readonly showNotice: Mock;
  readonly write: Mock<CpuProfileWriter['write']>;
}

interface HarnessOptions {
  readonly hasDebugger?: boolean;
  readonly isLayoutReady?: boolean;
  readonly isStartupProfileArmed?: boolean;
  readonly pluginLoadTimes?: PluginLoadTimes;
  readonly profile?: CpuProfile;
  readonly systemTemporaryFolder?: string;
  // `default` leaves the writer out, so the component builds its own.
  readonly writer?: 'default' | CpuProfileWriter | null;
}

type MockRendererDebugger = MockSendCommand & RendererDebugger;

interface MockSendCommand {
  readonly sendCommand: Mock<(method: string) => Promise<unknown>>;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: { loadData: vi.fn().mockResolvedValue(null), saveData: vi.fn().mockResolvedValue(undefined) },
    pluginEventSource: strictProxy<PluginEventSource>({})
  });
  const settings: PluginSettings = {
    ...pluginSettingsComponent.defaultSettings,
    cpuProfileDurationInSeconds: DURATION_IN_SECONDS,
    shouldProfileNextStartup: options.isStartupProfileArmed ?? false
  };
  vi.spyOn(pluginSettingsComponent, 'settings', 'get').mockReturnValue(settings);
  vi.spyOn(pluginSettingsComponent, 'editAndSave').mockImplementation(async (editor) => {
    await editor(settings);
  });
  const layoutReadyCallbacks: (() => void)[] = [];

  let isAttached = false;
  const sendCommand = vi.fn((method: string) => Promise.resolve(method === 'Profiler.stop' ? { profile: options.profile ?? PROFILE } : {}));
  const rendererDebugger = {
    attach: (): void => {
      isAttached = true;
    },
    detach: (): void => {
      isAttached = false;
    },
    isAttached: (): boolean => isAttached,
    isDevToolsOpen: (): boolean => false,
    sendCommand,
    sendCommandsForJson: async (commands: readonly DebuggerCommand[]): Promise<string> => JSON.stringify(await Promise.all(commands.map(({ method }) => sendCommand(method))))
  };

  const hide = vi.fn<() => void>();
  const noticeFragments: DocumentFragment[] = [];
  const showNotice = vi.fn((message: DocumentFragment | string, showNoticeOptions?: PluginNoticeComponentShowNoticeOptions) => {
    if (showNoticeOptions?.buttons) {
      const fragment = createFragment();
      fragment.append(message, createNoticeButtons({ buttons: showNoticeOptions.buttons, hideNotice: hide }));
      noticeFragments.push(fragment);
    }
    return { hide };
  });
  const write = vi.fn<CpuProfileWriter['write']>((fileName) => `/tmp/${fileName}`);

  const app = castTo<App>({
    appId: 'vault-id',
    plugins: { manifests: { known: { name: 'Known plugin' } } },
    vault: { getName: () => 'Vault' },
    workspace: {
      layoutReady: options.isLayoutReady ?? false,
      onLayoutReady: (callback: () => void): void => {
        layoutReadyCallbacks.push(callback);
      }
    }
  });
  const component = new CpuProfileComponent({
    app,
    getDebugger: (): null | RendererDebugger => options.hasDebugger === false ? null : rendererDebugger,
    logsComponent: new LogsComponent({
      app,
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({}),
      pluginSettingsComponent,
      systemTemporaryFolder: options.systemTemporaryFolder ?? tmpdir()
    }),
    ...(options.pluginLoadTimes && { pluginLoadTimes: options.pluginLoadTimes }),
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice: castTo<PluginNoticeComponent['showNotice']>(showNotice) }),
    pluginSettingsComponent,
    ...(options.writer !== 'default' && { writer: options.writer === undefined ? { write } : options.writer })
  });

  function fireLayoutReady(): void {
    for (const callback of layoutReadyCallbacks) {
      callback();
    }
  }

  return { component, fireLayoutReady, hide, noticeFragments, rendererDebugger, settings, showNotice, write };
}

describe('CpuProfileComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T21:30:00.000Z'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(CpuProfileModal.prototype, 'open').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should record for the configured duration, save the profile and open the summary', async () => {
    const { component, hide, rendererDebugger, write } = createHarness();
    component.load();
    expect(component.canRecord()).toBe(true);

    const promise = component.record();
    expect(component.isRecording()).toBe(true);
    expect(component.canRecord()).toBe(false);
    await vi.advanceTimersByTimeAsync(DURATION_IN_SECONDS * MILLISECONDS_PER_SECOND);
    const recording = await promise;

    expect(recording).toEqual({ filePath: '/tmp/cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile', isStartup: false, profile: PROFILE, timestamp: Date.parse('2026-12-08T21:30:00.000Z') });
    expect(write).toHaveBeenCalledWith('cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile', PROFILE, LogSubfolder.CpuProfiles);
    expect(rendererDebugger.sendCommand).toHaveBeenCalledWith('Profiler.stop');
    expect(hide).toHaveBeenCalledOnce();
    expect(component.isRecording()).toBe(false);
    expect(component.getLastRecording()).toBe(recording);
    expect(CpuProfileModal.prototype.open).toHaveBeenCalledOnce();
    component.unload();
  });

  it('should stop early from the notice button', async () => {
    const { component, noticeFragments } = createHarness();
    component.load();

    const promise = component.record();
    const fragment = noticeFragments[0];
    expect(fragment?.textContent).toContain('Recording a CPU profile for 5 s.');
    fragment?.querySelector('button')?.click();

    await expect(promise).resolves.not.toBeNull();
    component.unload();
  });

  it('should stop on unload and not open the summary', async () => {
    const { component } = createHarness();
    component.load();

    const promise = component.record();
    component.unload();

    await expect(promise).resolves.not.toBeNull();
    expect(CpuProfileModal.prototype.open).not.toHaveBeenCalled();
  });

  it('should refuse a second recording and record nothing without a debugger', async () => {
    const { component } = createHarness();
    const first = component.record();
    await expect(component.record()).resolves.toBeNull();
    component.stop();
    await first;

    const noDebugger = createHarness({ hasDebugger: false }).component;
    expect(noDebugger.canRecord()).toBe(false);
    await expect(noDebugger.record()).resolves.toBeNull();
  });

  it('should report a failed recording', async () => {
    const { component, rendererDebugger, showNotice } = createHarness();
    rendererDebugger.sendCommand.mockRejectedValueOnce(new Error('boom'));

    await expect(component.record()).resolves.toBeNull();
    expect(showNotice).toHaveBeenLastCalledWith('Could not record the CPU profile. See the console for details.');
    expect(component.isRecording()).toBe(false);
  });

  it('should still return the recording when it cannot be saved', async () => {
    const failingWrite = vi.fn(() => {
      throw new Error('disk full');
    });
    const failing = createHarness({ writer: { write: failingWrite } }).component;
    const promise = failing.record();
    failing.stop();
    await expect(promise).resolves.toMatchObject({ filePath: null });
    expect(console.error).toHaveBeenCalledWith('Could not save the CPU profile', expect.anything());

    const unsaved = createHarness({ writer: null }).component;
    const unsavedPromise = unsaved.record();
    unsaved.stop();
    await expect(unsavedPromise).resolves.toMatchObject({ filePath: null });
  });

  it('should save the profile as JSON in the logs folder on desktop', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'cpu-profile-test-'));
    try {
      const { component } = createHarness({ systemTemporaryFolder: folder, writer: 'default' });
      const promise = component.record();
      component.stop();
      const recording = await promise;

      expect(recording?.filePath).toBe(join(folder, 'obsidian-advanced-debug-mode', 'Vault-vault-id', 'cpu-profiles', 'cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile'));
      expect(JSON.parse(readFileSync(recording?.filePath ?? '', 'utf-8'))).toEqual(PROFILE);
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it('should save nothing off the desktop app', async () => {
    const isDesktop = Platform.isDesktop;
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    try {
      const { component } = createHarness({ writer: 'default' });
      const promise = component.record();
      component.stop();
      await expect(promise).resolves.toMatchObject({ filePath: null });
    } finally {
      Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isDesktop });
    }
  });

  it('should name a plugin by its manifest, or by its id', () => {
    const { component } = createHarness();
    expect(component.getPluginName('known')).toBe('Known plugin');
    expect(component.getPluginName('unknown')).toBe('unknown');
  });

  it('should open the last recording only once there is one', async () => {
    const { component } = createHarness();
    component.openLastRecording();
    expect(CpuProfileModal.prototype.open).not.toHaveBeenCalled();

    const promise = component.record();
    component.stop();
    await promise;
    component.openLastRecording();
    expect(CpuProfileModal.prototype.open).toHaveBeenCalledOnce();
  });

  it('should read the window\'s debugger by default, which jsdom does not have', () => {
    const component = new CpuProfileComponent({
      app: castTo<App>({}),
      logsComponent: castTo<LogsComponent>({}),
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({}),
      pluginSettingsComponent: castTo<PluginSettingsComponent>({})
    });

    expect(component.canRecord()).toBe(false);
  });

  describe('startup profile', () => {
    it('should arm and cancel it, offering the arm only with a debugger and while it is off', async () => {
      const { component, settings } = createHarness();
      expect(component.canArmStartupProfile()).toBe(true);

      await component.armStartupProfile();
      expect(settings.shouldProfileNextStartup).toBe(true);
      expect(component.isStartupProfileArmed()).toBe(true);
      expect(component.canArmStartupProfile()).toBe(false);

      await component.cancelStartupProfile();
      expect(settings.shouldProfileNextStartup).toBe(false);
      await component.cancelStartupProfile();

      expect(createHarness({ hasDebugger: false }).component.canArmStartupProfile()).toBe(false);
    });

    it('should record from the start to layout ready, save, disarm, and name the busiest plugins', async () => {
      const pluginLoadTimes = new PluginLoadTimes();
      const { component, fireLayoutReady, noticeFragments, rendererDebugger, settings, write } = createHarness({
        isStartupProfileArmed: true,
        pluginLoadTimes,
        profile: PLUGIN_PROFILE
      });
      component.load();

      await component.startStartupProfile();
      // Resolved once the recording runs, so the plugins after this one load into it.
      expect(rendererDebugger.sendCommand).toHaveBeenLastCalledWith('Profiler.start');
      expect(rendererDebugger.sendCommand).not.toHaveBeenCalledWith('Profiler.stop');
      expect(component.isRecording()).toBe(true);
      expect(pluginLoadTimes.isStartupProfiled()).toBe(true);
      expect(settings.shouldProfileNextStartup).toBe(true);

      fireLayoutReady();
      await expect(pluginLoadTimes.getStartupCpuProfilePath()).resolves.toBe('/tmp/startup-cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile');

      expect(write).toHaveBeenCalledWith('startup-cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile', PLUGIN_PROFILE, LogSubfolder.Startup);
      expect(settings.shouldProfileNextStartup).toBe(false);
      expect(component.isRecording()).toBe(false);
      expect(component.getLastRecording()).toMatchObject({ isStartup: true, profile: PLUGIN_PROFILE });
      const notice = noticeFragments.at(-1);
      expect(notice?.textContent).toContain('Profiled the startup up to layout ready: 4 ms, busy for 3 ms.');
      expect(notice?.textContent).toContain('Busiest plugins: Known plugin (2 ms), other (1 ms).');
      notice?.querySelector('button')?.click();
      expect(CpuProfileModal.prototype.open).toHaveBeenCalledOnce();
      component.unload();
    });

    it('should leave out the plugin list when no plugin was busy', async () => {
      const { component, fireLayoutReady, noticeFragments } = createHarness({ isStartupProfileArmed: true });
      component.load();
      await component.startStartupProfile();
      fireLayoutReady();
      await vi.runAllTimersAsync();

      expect(noticeFragments.at(-1)?.textContent).not.toContain('Busiest plugins');
      component.unload();
    });

    it('should stop at the cap when the layout never gets ready', async () => {
      const pluginLoadTimes = new PluginLoadTimes();
      const { component } = createHarness({ isStartupProfileArmed: true, pluginLoadTimes });
      await component.startStartupProfile();
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(pluginLoadTimes.getStartupCpuProfilePath()).resolves.not.toBeNull();
    });

    it('should do nothing when it is not armed, after the startup, or without a debugger, and leave it armed then', async () => {
      const notArmed = createHarness();
      await notArmed.component.startStartupProfile();
      expect(notArmed.rendererDebugger.sendCommand).not.toHaveBeenCalled();

      const afterStartup = createHarness({ isLayoutReady: true, isStartupProfileArmed: true });
      await afterStartup.component.startStartupProfile();
      expect(afterStartup.rendererDebugger.sendCommand).not.toHaveBeenCalled();
      expect(afterStartup.settings.shouldProfileNextStartup).toBe(true);

      // Mobile, sharing the desktop's settings through sync, leaves it armed for the desktop.
      const pluginLoadTimes = new PluginLoadTimes();
      const noDebugger = createHarness({ hasDebugger: false, isStartupProfileArmed: true, pluginLoadTimes });
      await noDebugger.component.startStartupProfile();
      expect(noDebugger.settings.shouldProfileNextStartup).toBe(true);
      expect(pluginLoadTimes.isStartupProfiled()).toBe(false);
      await expect(pluginLoadTimes.getStartupCpuProfilePath()).resolves.toBeNull();
    });

    it('should report a failed recording, disarm, and not wait for a start that never comes', async () => {
      const pluginLoadTimes = new PluginLoadTimes();
      const { component, rendererDebugger, settings, showNotice } = createHarness({ isStartupProfileArmed: true, pluginLoadTimes });
      rendererDebugger.sendCommand.mockRejectedValueOnce(new Error('boom'));

      await component.startStartupProfile();
      await expect(pluginLoadTimes.getStartupCpuProfilePath()).resolves.toBeNull();
      expect(showNotice).toHaveBeenLastCalledWith('Could not profile the startup. See the console for details.');
      expect(console.error).toHaveBeenCalledWith('Could not profile the startup', expect.anything());
      expect(settings.shouldProfileNextStartup).toBe(false);
      expect(component.isRecording()).toBe(false);
    });

    it('should keep the recording when the disarm cannot be saved, and show no notice once unloaded', async () => {
      const { component, fireLayoutReady, noticeFragments } = createHarness({ isStartupProfileArmed: true });
      vi.spyOn(castTo<CpuProfileComponentInternals>(component), 'setStartupProfileArmed').mockRejectedValue(new Error('read-only'));

      await component.startStartupProfile();
      fireLayoutReady();
      await vi.runAllTimersAsync();

      expect(console.error).toHaveBeenCalledWith('Could not turn off the startup profile', expect.anything());
      expect(component.getLastRecording()).toMatchObject({ isStartup: true });
      expect(noticeFragments).toHaveLength(0);
    });

    it('should refuse to start while a recording runs', async () => {
      const pluginLoadTimes = new PluginLoadTimes();
      const { component } = createHarness({ isStartupProfileArmed: true, pluginLoadTimes });
      const manual = component.record();

      await component.startStartupProfile();
      expect(pluginLoadTimes.isStartupProfiled()).toBe(false);
      component.stop();
      await manual;
    });
  });
});
