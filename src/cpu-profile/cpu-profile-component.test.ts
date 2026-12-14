import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type { App } from 'obsidian';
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

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { CpuProfileWriter } from './cpu-profile-component.ts';
import type { CpuProfile } from './cpu-profile.ts';

import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { CpuProfileComponent } from './cpu-profile-component.ts';
import { CpuProfileModal } from './cpu-profile-modal.ts';

const PROFILE: CpuProfile = { endTime: 1000, nodes: [], startTime: 0 };
const DURATION_IN_SECONDS = 5;
const MILLISECONDS_PER_SECOND = 1000;

interface Harness {
  readonly component: CpuProfileComponent;
  readonly hide: Mock<() => void>;
  readonly noticeFragments: DocumentFragment[];
  readonly rendererDebugger: MockRendererDebugger;
  readonly showNotice: Mock;
  readonly write: Mock<(fileName: string, profile: CpuProfile) => string>;
}

interface HarnessOptions {
  readonly diagnosticsFolder?: string;
  readonly hasDebugger?: boolean;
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
  vi.spyOn(pluginSettingsComponent, 'settings', 'get').mockReturnValue({
    ...pluginSettingsComponent.defaultSettings,
    cpuProfileDurationInSeconds: DURATION_IN_SECONDS,
    memoryDiagnosticsFolder: options.diagnosticsFolder ?? ''
  });

  let isAttached = false;
  const rendererDebugger = {
    attach: (): void => {
      isAttached = true;
    },
    detach: (): void => {
      isAttached = false;
    },
    isAttached: (): boolean => isAttached,
    sendCommand: vi.fn((method: string) => Promise.resolve(method === 'Profiler.stop' ? { profile: PROFILE } : {}))
  };

  const hide = vi.fn<() => void>();
  const noticeFragments: DocumentFragment[] = [];
  const showNotice = vi.fn((message: DocumentFragment | string) => {
    if (typeof message !== 'string') {
      noticeFragments.push(message);
    }
    return { hide };
  });
  const write = vi.fn<(fileName: string, profile: CpuProfile) => string>((fileName) => `/tmp/${fileName}`);

  const component = new CpuProfileComponent({
    app: castTo<App>({ plugins: { manifests: { known: { name: 'Known plugin' } } }, vault: { getName: () => 'Vault' } }),
    getDebugger: (): null | RendererDebugger => options.hasDebugger === false ? null : rendererDebugger,
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice: castTo<PluginNoticeComponent['showNotice']>(showNotice) }),
    pluginSettingsComponent,
    ...(options.writer !== 'default' && { writer: options.writer === undefined ? { write } : options.writer })
  });

  return { component, hide, noticeFragments, rendererDebugger, showNotice, write };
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

    expect(recording).toEqual({ filePath: '/tmp/cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile', profile: PROFILE, timestamp: Date.parse('2026-12-08T21:30:00.000Z') });
    expect(write).toHaveBeenCalledWith('cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile', PROFILE);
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

  it('should save the profile as JSON in the diagnostics folder on desktop', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'cpu-profile-test-'));
    try {
      const { component } = createHarness({ diagnosticsFolder: folder, writer: 'default' });
      const promise = component.record();
      component.stop();
      const recording = await promise;

      expect(recording?.filePath).toBe(join(folder, 'cpu-profile-2026-12-08T21-30-00.000Z.cpuprofile'));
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
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({}),
      pluginSettingsComponent: castTo<PluginSettingsComponent>({})
    });

    expect(component.canRecord()).toBe(false);
  });
});
