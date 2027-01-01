import type {
  PluginNoticeComponent,
  PluginNoticeComponentShowNoticeOptions
} from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { NoticeButton } from '@mnaoumov/obsidian-lib/notice-buttons';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type { App } from 'obsidian';
import type { Mock } from 'vitest';

import { PluginNoticeMode } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  mkdtempSync,
  readdirSync,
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

import type { CpuProfile } from '../cpu-profile/cpu-profile.ts';
import type {
  DebuggerCommand,
  RendererDebugger
} from '../diagnostics/renderer-debugger.ts';
import type { PluginSettings } from '../settings/plugin-settings.ts';
import type { FreezeProfileWriter } from './freeze-profiler-component.ts';

import { LogsComponent } from '../diagnostics/logs-component.ts';
import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { FreezeProfileModal } from './freeze-profile-modal.ts';
import { FreezeProfilerComponent } from './freeze-profiler-component.ts';

const START = Date.parse('2026-12-14T16:00:00.000Z');
const SEGMENT = 10_000;

const BUSY_PROFILE: CpuProfile = {
  endTime: 1_000_000,
  nodes: [
    { callFrame: { functionName: '(root)', url: '' }, children: [2, 3], id: 1 },
    { callFrame: { functionName: '(idle)', url: '' }, id: 2 },
    { callFrame: { functionName: 'block', url: 'app://obsidian.md/_plugin/abc/blocky?id=blocky' }, id: 3 }
  ],
  // 500 ms blocked, then 500 ms idle.
  samples: [3, 2],
  startTime: 0,
  timeDeltas: [0, 500_000]
};

const OTHER_BUSY_PROFILE: CpuProfile = {
  ...BUSY_PROFILE,
  // Longer than the other one, so it leads the window.
  endTime: 3_000_000,
  nodes: BUSY_PROFILE.nodes.map((node) => node.id === 3 ? { ...node, callFrame: { functionName: 'other', url: 'app://obsidian.md/_plugin/abc/other?id=other' } } : node),
  timeDeltas: [0, 2_500_000]
};

const IDLE_PROFILE: CpuProfile = { ...BUSY_PROFILE, samples: [2], timeDeltas: [0] };

interface FreezeTime {
  readonly endInMilliseconds: number;
  readonly startInMilliseconds: number;
}

interface Harness {
  readonly appendedLines: string[];
  readonly component: FreezeProfilerComponent;
  readonly isDevToolsOpen: Mock<() => boolean>;
  readonly openFile: Mock<(filePath: string) => Promise<void>>;
  readonly profiles: CpuProfile[];
  readonly rendererDebugger: MockRendererDebugger;
  readonly setAutoHide: Mock;
  readonly showNotice: Mock;
  readonly write: Mock<(fileName: string, profile: CpuProfile) => string>;
  readonly writeClipboard: Mock<(text: string) => Promise<void>>;
  readonly writeReport: Mock<(fileName: string, report: string) => string>;
}

interface HarnessOptions {
  readonly hasDebugger?: boolean;
  readonly settings?: Partial<PluginSettings>;
  // How long `Profiler.start` blocks the renderer.
  readonly startDurationInMilliseconds?: number;
  readonly systemTemporaryFolder?: string;
  // `default` leaves the writer out, so the component builds its own.
  readonly writer?: 'default' | FreezeProfileWriter | null;
}

type MockRendererDebugger = MockSendCommand & RendererDebugger;

interface MockSendCommand {
  readonly sendCommand: Mock<(method: string) => Promise<unknown>>;
}

// A segment in which `blocky` blocks the window at the given times.
function createBusyProfile(durationInMilliseconds: number, freezes: readonly FreezeTime[]): CpuProfile {
  const times = [0, ...freezes.flatMap(({ endInMilliseconds, startInMilliseconds }) => [startInMilliseconds, endInMilliseconds])];
  return {
    ...BUSY_PROFILE,
    endTime: durationInMilliseconds * 1000,
    samples: times.map((_time, index) => index % 2 === 0 ? 2 : 3),
    timeDeltas: times.map((time, index) => (time - (times[index - 1] ?? 0)) * 1000)
  };
}

function createHarness(options: HarnessOptions = {}): Harness {
  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: { loadData: vi.fn().mockResolvedValue(null), saveData: vi.fn().mockResolvedValue(undefined) },
    pluginEventSource: strictProxy<PluginEventSource>({})
  });
  vi.spyOn(pluginSettingsComponent, 'settings', 'get').mockReturnValue({
    ...pluginSettingsComponent.defaultSettings,
    freezeNoticeBlockedSeconds: 0.5,
    ...options.settings
  });

  // The profile each `Profiler.stop` hands over, in order; idle once they run out.
  const profiles: CpuProfile[] = [];
  let isAttached = false;
  const createdAt = Date.now();
  let blockedTime = 0;
  const isDevToolsOpen = vi.fn<() => boolean>(() => false);
  const sendCommand = vi.fn((method: string) => {
    if (method === 'Profiler.start') {
      blockedTime += options.startDurationInMilliseconds ?? 0;
    }
    return Promise.resolve(getCommandResult(method, profiles, Date.now() - createdAt + blockedTime));
  });
  const rendererDebugger = {
    attach: (): void => {
      isAttached = true;
    },
    detach: (): void => {
      isAttached = false;
    },
    isAttached: (): boolean => isAttached,
    isDevToolsOpen,
    sendCommand,
    sendCommandsForJson: async (commands: readonly DebuggerCommand[]): Promise<string> => JSON.stringify(await Promise.all(commands.map(({ method }) => sendCommand(method))))
  };

  const setAutoHide = vi.fn();
  const showNotice = vi.fn(() => ({ containerEl: createDiv(), hide: vi.fn(), setAutoHide }));
  const write = vi.fn<(fileName: string, profile: CpuProfile) => string>((fileName) => `/tmp/${fileName}`);
  const writeClipboard = vi.fn<(text: string) => Promise<void>>(() => noopAsync());
  const appendedLines: string[] = [];

  const writeReport = vi.fn<(fileName: string, report: string) => string>((fileName) => `/tmp/${fileName}`);
  const app = castTo<App>({ appId: 'vault-id', plugins: { manifests: { blocky: { name: 'Blocky' } } }, vault: { getName: () => 'Vault' } });
  const pluginNoticeComponent = strictProxy<PluginNoticeComponent>({ showNotice: castTo<PluginNoticeComponent['showNotice']>(showNotice) });
  const logsComponent = new LogsComponent({
    app,
    pluginNoticeComponent,
    pluginSettingsComponent,
    systemTemporaryFolder: options.systemTemporaryFolder ?? tmpdir()
  });
  const openFile = vi.spyOn(logsComponent, 'openFile').mockResolvedValue(undefined);

  const component = new FreezeProfilerComponent({
    app,
    getDebugger: (): null | RendererDebugger => options.hasDebugger === false ? null : rendererDebugger,
    host: {
      appendTrailLine: (line: string): void => {
        appendedLines.push(line);
      },
      getActivity: (): string => 'command app:reload ended 5s ago (ran 0s)'
    },
    logsComponent,
    now: (): number => Date.now(),
    performanceNow: (): number => Date.now() - createdAt,
    pluginId: 'advanced-debug-mode',
    pluginNoticeComponent,
    pluginSettingsComponent,
    writeClipboard,
    ...(options.writer !== 'default' && { writer: options.writer === undefined ? { write, writeReport } : options.writer })
  });

  return { appendedLines, component, isDevToolsOpen, openFile, profiles, rendererDebugger, setAutoHide, showNotice, write, writeClipboard, writeReport };
}

function getCommandResult(method: string, profiles: CpuProfile[], clock: number): unknown {
  switch (method) {
    case 'Profiler.stop': {
      return { profile: profiles.shift() ?? IDLE_PROFILE };
    }
    case 'Runtime.evaluate': {
      return { result: { value: clock } };
    }
    default: {
      return {};
    }
  }
}

function getNoticeButtons(showNotice: Mock): readonly NoticeButton[] {
  return castTo<PluginNoticeComponentShowNoticeOptions>(showNotice.mock.calls[0]?.[1]).buttons ?? [];
}

function getNoticeFragment(showNotice: Mock): DocumentFragment {
  return castTo<DocumentFragment>(showNotice.mock.calls[0]?.[0]);
}

describe('FreezeProfilerComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(FreezeProfileModal.prototype, 'open').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should record segments, write the freezes to the trail, save one profile and name the culprit once', async () => {
    const { appendedLines, component, profiles, showNotice, write } = createHarness();
    profiles.push(BUSY_PROFILE, IDLE_PROFILE, BUSY_PROFILE);

    component.load();
    await vi.advanceTimersByTimeAsync(0);
    expect(component.isRunning()).toBe(true);

    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(appendedLines).toHaveLength(1);
    expect(JSON.parse(appendedLines[0] ?? '')).toMatchObject({
      activity: 'command app:reload ended 5s ago (ran 0s)',
      blockedTimeInMilliseconds: 500,
      entryType: 'cpu-profile',
      profileFilePath: '/tmp/freeze-profile-2026-12-14T16-00-00.000Z.cpuprofile',
      shares: [{ heaviestStack: ['block plugin:blocky'], source: 'Blocky (blocky)' }]
    });
    expect(write).toHaveBeenCalledOnce();
    expect(showNotice).toHaveBeenCalledOnce();
    expect(getNoticeFragment(showNotice).textContent).toContain('Blocky blocked the window for 0.5 of the last 60 s.');
    expect(getNoticeFragment(showNotice).querySelector('code')?.textContent).toBe('Blocky');
    expect(showNotice.mock.calls[0]).toEqual([expect.anything(), { buttons: expect.any(Array) as unknown, mode: PluginNoticeMode.Separate, onHide: expect.any(Function) as unknown }]);

    // An idle segment adds nothing but its cost.
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(appendedLines).toHaveLength(1);
    expect(component.getOverhead()).toEqual({
      ownTimeInMilliseconds: 0,
      recordedInMilliseconds: 2000,
      segmentCount: 2,
      unrecordedInMilliseconds: 0,
      waitInMilliseconds: 0
    });

    // Within the save interval and the cooldown: neither saved nor noticed again.
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(appendedLines).toHaveLength(2);
    expect(JSON.parse(appendedLines[1] ?? '')).toMatchObject({ profileFilePath: null });
    expect(write).toHaveBeenCalledOnce();
    expect(showNotice).toHaveBeenCalledOnce();

    expect(component.getRecords()).toHaveLength(2);
    expect(component.getTotals().culprits[0]).toEqual({ culprit: { kind: 'plugin', pluginId: 'blocky' }, timeInMilliseconds: 1000 });
    expect(component.getWindowInMilliseconds()).toBe(60_000);

    component.unload();
    await vi.advanceTimersByTimeAsync(0);
  });

  it('should add later culprits to the open notice, starting its time again, and show a new one once it is hidden', async () => {
    const { component, profiles, setAutoHide, showNotice } = createHarness({ settings: { freezeNoticeCooldownInMinutes: 0 } });
    profiles.push(BUSY_PROFILE, OTHER_BUSY_PROFILE);
    component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(setAutoHide).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(showNotice).toHaveBeenCalledOnce();
    expect(setAutoHide).toHaveBeenCalledExactlyOnceWith(10_000);
    const lines = [...(getNoticeFragment(showNotice).firstElementChild?.children ?? [])].map((line) => line.textContent);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('other blocked the window for 2.5 of the last 60 s.');
    expect(lines[1]).toContain('Blocky blocked the window for 0.5 of the last 60 s.');

    await castTo<PluginNoticeComponentShowNoticeOptions>(showNotice.mock.calls[0]?.[1]).onHide?.({ isCloseButtonClicked: false, isUserAction: false });
    profiles.push(OTHER_BUSY_PROFILE);
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(showNotice).toHaveBeenCalledTimes(2);

    // The details keep the lines of the hidden notice beside those of the new one.
    const historyEl = createDiv();
    component.renderNoticeHistory(historyEl);
    expect(historyEl.childElementCount).toBe(2);
    expect(historyEl.firstElementChild?.textContent).toContain('Named 2 times since');
    expect(historyEl.lastElementChild?.textContent).toContain('Blocky blocked the window for 0.5 of the last 60 s.');
    component.unload();
  });

  it('should name the freezes of a stretched segment at the time they came', async () => {
    const { appendedLines, component, isDevToolsOpen, profiles, showNotice, writeReport } = createHarness({
      settings: { freezeNoticeBlockedSeconds: 4, freezeNoticeCooldownInMinutes: 1 },
      // So the segment lasts 150 s.
      startDurationInMilliseconds: 3000
    });
    isDevToolsOpen.mockReturnValue(true);
    expect(component.getStretchedSegmentDuration()).toBeNull();
    component.load();
    await vi.advanceTimersByTimeAsync(0);
    expect(component.getStretchedSegmentDuration()).toBe(150_000);

    profiles.push(createBusyProfile(150_000, [
      // Across the first 10 s, and the only one that is over the limit by itself.
      { endInMilliseconds: 14_000, startInMilliseconds: 9000 },
      // Two that reach the limit together, after the cooldown.
      { endInMilliseconds: 102_000, startInMilliseconds: 100_000 },
      { endInMilliseconds: 125_000, startInMilliseconds: 122_000 }
    ]));
    await vi.advanceTimersByTimeAsync(149_999);
    expect(showNotice).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(JSON.parse(appendedLines[0] ?? '')).toMatchObject({ blockedTimeInMilliseconds: 10_000, hadKeepAlive: false });
    expect(showNotice).toHaveBeenCalledOnce();
    const line = getNoticeFragment(showNotice).firstElementChild?.textContent ?? '';
    const firstTime = new Date(START + 14_000).toLocaleTimeString();
    expect(line).toBe(`${new Date(START + 125_000).toLocaleTimeString()}: Blocky blocked the window for 5 of the last 60 s. Named 2 times since ${firstTime}.`);
    expect(writeReport.mock.calls[0]?.[1]).toContain('Blocked for 5 of the last 60 s.');
    component.unload();
    await vi.advanceTimersByTimeAsync(0);
  });

  it('should not name a culprit under the limit', async () => {
    const { component, profiles, showNotice } = createHarness({ settings: { freezeNoticeBlockedSeconds: 10 } });
    profiles.push(BUSY_PROFILE);

    component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(component.getRecords()).toHaveLength(1);
    expect(showNotice).not.toHaveBeenCalled();
    component.unload();
  });

  it('should save the report, and offer the details, the report and a copy of it from the notice', async () => {
    const { component, openFile, profiles, showNotice, writeClipboard, writeReport } = createHarness();
    profiles.push(BUSY_PROFILE);
    component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT);

    const reportFileName = writeReport.mock.calls[0]?.[0] ?? '';
    expect(reportFileName).toMatch(/^freeze-report-2026-12-14T[\d.-]+Z\.md$/);
    expect(writeReport).toHaveBeenCalledExactlyOnceWith(reportFileName, expect.stringContaining('- Blocky (blocky): 0.5 s'));

    const buttons = getNoticeButtons(showNotice);
    expect(buttons.map((button) => [button.text, button.shouldHideNotice])).toEqual([['Details', false], ['Open report', false], ['Copy report', false]]);
    for (const button of buttons) {
      await button.onClick();
    }
    expect(FreezeProfileModal.prototype.open).toHaveBeenCalledOnce();
    expect(openFile).toHaveBeenCalledExactlyOnceWith(`/tmp/${reportFileName}`);
    expect(writeClipboard).toHaveBeenCalledWith(expect.stringContaining('- Blocky (blocky): 0.5 s'));
    expect(showNotice).toHaveBeenLastCalledWith('The freeze report is copied to the clipboard.');
    component.unload();
  });

  it('should rewrite the report of the open notice when a culprit is added to it', async () => {
    const { component, profiles, writeReport } = createHarness({ settings: { freezeNoticeCooldownInMinutes: 0 } });
    profiles.push(BUSY_PROFILE, OTHER_BUSY_PROFILE);
    component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT * 2);

    expect(writeReport).toHaveBeenCalledTimes(2);
    expect(writeReport.mock.calls[1]?.[0]).toBe(writeReport.mock.calls[0]?.[0]);
    expect(writeReport.mock.calls[1]?.[1]).toContain('other');
    component.unload();
  });

  it('should write nothing while the logs are off, and still show the notice', async () => {
    const { component, profiles, showNotice, write, writeReport } = createHarness({ settings: { shouldKeepLogs: false } });
    profiles.push(BUSY_PROFILE);
    component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT);

    expect(write).not.toHaveBeenCalled();
    expect(writeReport).not.toHaveBeenCalled();
    expect(getNoticeButtons(showNotice).map((button) => button.text)).toEqual(['Details', 'Copy report']);
    component.unload();
  });

  it('should hand over the last segment on unload without a notice', async () => {
    const { appendedLines, component, profiles, showNotice } = createHarness();
    component.load();
    await vi.advanceTimersByTimeAsync(0);

    profiles.push(BUSY_PROFILE);
    component.unload();
    await vi.advanceTimersByTimeAsync(0);
    expect(appendedLines).toHaveLength(1);
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should keep only the latest records', async () => {
    const { component, profiles } = createHarness();
    profiles.push(...Array.from({ length: 52 }, () => BUSY_PROFILE));
    component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT * 52);
    expect(component.getRecords()).toHaveLength(50);
    component.unload();
  });

  it('should log a profiler failure once and stop', async () => {
    const { component, rendererDebugger } = createHarness();
    rendererDebugger.sendCommand.mockRejectedValue(new Error('detached'));

    component.load();
    await vi.advanceTimersByTimeAsync(0);
    expect(component.isRunning()).toBe(false);
    expect(console.error).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledWith('The freeze profiler stopped', expect.anything());

    component.unload();
    component.load();
    await vi.advanceTimersByTimeAsync(0);
    expect(console.error).toHaveBeenCalledOnce();
    component.unload();
  });

  it('should do nothing without a debugger', () => {
    const { component } = createHarness({ hasDebugger: false });
    component.load();
    expect(component.isRunning()).toBe(false);
    component.openDetails();
    expect(FreezeProfileModal.prototype.open).toHaveBeenCalledOnce();
    component.unload();
  });

  it('should keep a record when the profile cannot be saved', async () => {
    const failing = createHarness({
      writer: {
        write: (): string => {
          throw new Error('disk full');
        },
        writeReport: (): string => {
          throw new Error('disk full');
        }
      }
    });
    failing.profiles.push(BUSY_PROFILE);
    failing.component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(failing.component.getRecords()[0]?.profileFilePath).toBeNull();
    expect(console.error).toHaveBeenCalledWith('Could not save the freeze profile', expect.anything());
    expect(console.error).toHaveBeenCalledWith('Could not save the freeze report', expect.anything());
    expect(getNoticeButtons(failing.showNotice).map((button) => button.text)).toEqual(['Details', 'Copy report']);
    failing.component.unload();

    const unsaved = createHarness({ writer: null });
    unsaved.profiles.push(BUSY_PROFILE);
    unsaved.component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(unsaved.component.getRecords()[0]?.profileFilePath).toBeNull();
    unsaved.component.unload();
  });

  it('should save the profile as JSON and the report in the logs folder on desktop', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'freeze-profile-test-'));
    try {
      const { component, profiles } = createHarness({ systemTemporaryFolder: folder, writer: 'default' });
      profiles.push(BUSY_PROFILE);
      component.load();
      await vi.advanceTimersByTimeAsync(SEGMENT);

      const filePath = component.getRecords()[0]?.profileFilePath ?? '';
      const logsFolder = join(folder, 'obsidian-advanced-debug-mode', 'Vault-vault-id');
      expect(filePath).toBe(join(logsFolder, 'freezes', 'freeze-profile-2026-12-14T16-00-00.000Z.cpuprofile'));
      expect(JSON.parse(readFileSync(filePath, 'utf-8'))).toEqual(BUSY_PROFILE);
      const [reportFileName = ''] = readdirSync(join(logsFolder, 'reports'));
      expect(readFileSync(join(logsFolder, 'reports', reportFileName), 'utf-8')).toContain('- Blocky (blocky): 0.5 s');
      component.unload();
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it('should save nothing off the desktop app', async () => {
    const isDesktop = Platform.isDesktop;
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    try {
      const { component, profiles } = createHarness({ writer: 'default' });
      profiles.push(BUSY_PROFILE);
      component.load();
      await vi.advanceTimersByTimeAsync(SEGMENT);
      expect(component.getRecords()[0]?.profileFilePath).toBeNull();
      component.unload();
    } finally {
      Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isDesktop });
    }
  });

  it('should name a plugin by its manifest', () => {
    const { component } = createHarness();
    expect(component.getPluginName('blocky')).toBe('Blocky');
    expect(component.getPluginName('gone')).toBeNull();
  });

  it('should read the clocks by default', async () => {
    const { rendererDebugger } = createHarness();
    const component = new FreezeProfilerComponent({
      app: castTo<App>({ plugins: { manifests: {} } }),
      getDebugger: (): RendererDebugger => rendererDebugger,
      host: { appendTrailLine: vi.fn(), getActivity: (): string => '' },
      logsComponent: castTo<LogsComponent>({}),
      pluginId: 'advanced-debug-mode',
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice: castTo<PluginNoticeComponent['showNotice']>(vi.fn()) }),
      pluginSettingsComponent: castTo<PluginSettingsComponent>({ settings: { freezeNoticeBlockedSeconds: 100, freezeNoticeCooldownInMinutes: 10, freezeThresholdInMilliseconds: 200 } }),
      writer: null
    });

    component.load();
    await vi.advanceTimersByTimeAsync(SEGMENT);
    expect(component.getOverhead().segmentCount).toBe(1);
    component.unload();
  });

  it('should read the window\'s debugger, the clocks and the clipboard by default', async () => {
    const writeText = vi.fn(() => noopAsync());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const showNotice = vi.fn();
    const component = new FreezeProfilerComponent({
      app: castTo<App>({}),
      host: { appendTrailLine: vi.fn(), getActivity: (): string => '' },
      logsComponent: castTo<LogsComponent>({}),
      pluginId: 'advanced-debug-mode',
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice: castTo<PluginNoticeComponent['showNotice']>(showNotice) }),
      pluginSettingsComponent: castTo<PluginSettingsComponent>({ settings: { freezeNoticeCooldownInMinutes: 10 } })
    });

    component.load();
    expect(component.isRunning()).toBe(false);
    expect(component.getTotals()).toEqual({ blockedTimeInMilliseconds: 0, culprits: [] });
    await component.copyReport();
    expect(writeText).toHaveBeenCalledWith('Blocked for 0 of the last 60 s.');
    component.unload();
    vi.unstubAllGlobals();
  });
});
