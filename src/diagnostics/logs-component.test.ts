import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App } from 'obsidian';
import type { Mock } from 'vitest';

import { confirm } from '@mnaoumov/obsidian-lib/modals/confirm';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { waitForAllAsyncOperations } from '@mnaoumov/typescript-test-toolkit/async-operation-tracking';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import nodeFs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  dirname,
  join
} from 'node:path';
import { Platform } from 'obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';

import { LogsComponent } from './logs-component.ts';
import { LogSubfolder } from './logs.ts';

vi.mock('@mnaoumov/obsidian-lib/modals/confirm', () => ({
  confirm: vi.fn()
}));

const HOUR = 3_600_000;
const MILLISECONDS_IN_SECOND = 1000;
const FIFTEEN_DAYS = 1_296_000_000;
const OLD_PROFILE = join(LogSubfolder.Freezes, 'freeze-profile-2026-12-01T10-00-00.000Z.cpuprofile');
const NEW_PROFILE = join(LogSubfolder.Freezes, 'freeze-profile-2026-12-24T10-00-00.000Z.cpuprofile');
const ASKED_FOR_PROFILE = join(LogSubfolder.CpuProfiles, 'cpu-profile-2026-12-01T10-00-00.000Z.cpuprofile');
const TRAIL = join(LogSubfolder.Memory, 'memory-trail.jsonl');

interface Harness {
  readonly component: LogsComponent;
  readonly fireLayoutReady: () => void;
  readonly showNotice: Mock;
}

describe('LogsComponent', () => {
  let temporaryFolder: string;
  let logsFolder: string;
  let isSavedDesktop: boolean;

  function createHarness(): Harness {
    const layoutReadyCallbacks: (() => void)[] = [];
    const showNotice = vi.fn();
    const component = new LogsComponent({
      app: castTo<App>({
        appId: 'vault-id',
        vault: { getName: () => 'Vault' },
        workspace: {
          onLayoutReady: (callback: () => void): void => {
            layoutReadyCallbacks.push(callback);
          }
        }
      }),
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice }),
      pluginSettingsComponent: castTo<PluginSettingsComponent>({ settings: { logsMaxAgeInDays: 14, logsMaxSizeInMegabytes: 100, trailMaxSizeInMegabytes: 0.00001 } }),
      systemTemporaryFolder: temporaryFolder
    });
    return {
      component,
      fireLayoutReady(): void {
        for (const callback of layoutReadyCallbacks) {
          callback();
        }
      },
      showNotice
    };
  }

  function writeLog(relativePath: string, ageInMilliseconds = 0): string {
    const filePath = join(logsFolder, relativePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, 'log');
    const modifiedTime = (Date.now() - ageInMilliseconds) / MILLISECONDS_IN_SECOND;
    utimesSync(filePath, modifiedTime, modifiedTime);
    return filePath;
  }

  function setDesktop(isDesktop: boolean): void {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isDesktop });
  }

  function stubShell(openPath: (path: string) => Promise<string>): void {
    Object.defineProperty(window, 'electron', { configurable: true, value: { remote: { shell: { openPath } } } });
  }

  beforeEach(() => {
    isSavedDesktop = Platform.isDesktop;
    setDesktop(true);
    temporaryFolder = mkdtempSync(join(tmpdir(), 'logs-component-test-'));
    logsFolder = join(temporaryFolder, 'obsidian-advanced-debug-mode', 'Vault-vault-id');
    vi.mocked(confirm).mockReset();
  });

  afterEach(() => {
    setDesktop(isSavedDesktop);
    Reflect.deleteProperty(window, 'electron');
    rmSync(temporaryFolder, { force: true, recursive: true });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should append to a trail, rotate it at its limit and read it with its backup', () => {
    const { component } = createHarness();
    expect(component.readTrail(LogSubfolder.Startup, 'startup-history.jsonl')).toBe('');

    component.append(LogSubfolder.Startup, 'startup-history.jsonl', 'a line over the limit\n');
    component.append(LogSubfolder.Startup, 'startup-history.jsonl', 'the next line\n');

    const filePath = join(logsFolder, 'startup', 'startup-history.jsonl');
    expect(component.getFilePath(LogSubfolder.Startup, 'startup-history.jsonl')).toBe(filePath);
    expect(readFileSync(filePath, 'utf-8')).toBe('the next line\n');
    expect(readFileSync(`${filePath}.1`, 'utf-8')).toBe('a line over the limit\n');
    expect(component.readTrail(LogSubfolder.Startup, 'startup-history.jsonl')).toBe('a line over the limit\nthe next line\n');
  });

  it('should make the folder again when it disappeared', () => {
    const { component } = createHarness();
    const filePath = component.write(LogSubfolder.Reports, 'report.md', 'one');
    expect(filePath).toBe(join(logsFolder, 'reports', 'report.md'));
    rmSync(logsFolder, { recursive: true });

    component.write(LogSubfolder.Reports, 'report.md', 'two');
    expect(readFileSync(filePath ?? '', 'utf-8')).toBe('two');
  });

  it('should use the system temp folder by default', () => {
    const component = new LogsComponent({
      app: castTo<App>({ appId: 'vault-id', vault: { getName: () => 'Vault' } }),
      pluginNoticeComponent: strictProxy<PluginNoticeComponent>({}),
      pluginSettingsComponent: castTo<PluginSettingsComponent>({})
    });
    expect(component.getFolder()).toBe(join(tmpdir(), 'obsidian-advanced-debug-mode', 'Vault-vault-id'));
  });

  it('should delete the old logs at layout ready and every hour, but nothing the user asked for', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { component, fireLayoutReady } = createHarness();
    const oldProfile = writeLog(OLD_PROFILE, FIFTEEN_DAYS);
    const newProfile = writeLog(NEW_PROFILE);
    const askedForProfile = writeLog(ASKED_FOR_PROFILE, FIFTEEN_DAYS);
    component.load();
    expect(existsSync(oldProfile)).toBe(true);

    fireLayoutReady();
    await waitForAllAsyncOperations();
    expect(existsSync(oldProfile)).toBe(false);
    expect(existsSync(newProfile)).toBe(true);
    expect(existsSync(askedForProfile)).toBe(true);

    writeLog(OLD_PROFILE, FIFTEEN_DAYS);
    vi.advanceTimersByTime(HOUR);
    await waitForAllAsyncOperations();
    expect(existsSync(oldProfile)).toBe(false);

    component.unload();
    writeLog(OLD_PROFILE, FIFTEEN_DAYS);
    fireLayoutReady();
    await waitForAllAsyncOperations();
    expect(existsSync(oldProfile)).toBe(true);
  });

  it('should log a file it cannot delete', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component } = createHarness();
    // A folder under a log's name: `rm` without `recursive` refuses it.
    const folder = join(logsFolder, OLD_PROFILE);
    mkdirSync(folder, { recursive: true });
    const oldTime = (Date.now() - FIFTEEN_DAYS) / MILLISECONDS_IN_SECOND;
    utimesSync(folder, oldTime, oldTime);

    await component.cleanUp();
    expect(consoleError).toHaveBeenCalledWith('Could not delete a log', expect.objectContaining({ filePath: folder }));
  });

  it('should skip a log deleted since the listing', async () => {
    const { component } = createHarness();
    const oldProfile = writeLog(OLD_PROFILE, FIFTEEN_DAYS);
    const statSync = vi.spyOn(nodeFs, 'statSync').mockReturnValue(undefined);
    await component.cleanUp();
    statSync.mockRestore();
    expect(existsSync(oldProfile)).toBe(true);
  });

  it('should delete the kept logs only when the user agrees', async () => {
    const { component } = createHarness();
    await component.offerToDeleteLogs();
    expect(confirm).not.toHaveBeenCalled();

    const trail = writeLog(TRAIL);
    const profile = writeLog(NEW_PROFILE);
    const askedForProfile = writeLog(ASKED_FOR_PROFILE);
    vi.mocked(confirm).mockResolvedValueOnce(false);
    await component.offerToDeleteLogs();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('2 earlier log file(s)') as unknown }));
    expect(existsSync(trail)).toBe(true);

    vi.mocked(confirm).mockResolvedValueOnce(true);
    await component.offerToDeleteLogs();
    expect(existsSync(trail)).toBe(false);
    expect(existsSync(profile)).toBe(false);
    expect(existsSync(askedForProfile)).toBe(true);
  });

  it('should make and open the folder, and open a file', async () => {
    const openPath = vi.fn<(path: string) => Promise<string>>().mockResolvedValue('');
    stubShell(openPath);
    const { component, showNotice } = createHarness();

    await component.openFolder();
    expect(existsSync(logsFolder)).toBe(true);
    expect(openPath).toHaveBeenCalledExactlyOnceWith(logsFolder);

    await component.openFile('/report.md');
    expect(openPath).toHaveBeenLastCalledWith('/report.md');
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should say when a path cannot be opened', async () => {
    const { component, showNotice } = createHarness();
    await component.openFile('/report.md');
    expect(showNotice).toHaveBeenLastCalledWith('Could not open /report.md: the desktop shell is not available');

    stubShell(() => Promise.resolve('No such file'));
    await component.openFile('/report.md');
    expect(showNotice).toHaveBeenLastCalledWith('Could not open /report.md: No such file');
  });

  it('should do nothing off the desktop app', async () => {
    writeLog(OLD_PROFILE, FIFTEEN_DAYS);
    setDesktop(false);
    const { component } = createHarness();
    component.load();
    component.append(LogSubfolder.Memory, 'memory-trail.jsonl', 'line\n');
    await component.cleanUp();
    await component.offerToDeleteLogs();
    await component.openFolder();

    expect(component.getFilePath(LogSubfolder.Memory, 'memory-trail.jsonl')).toBeNull();
    expect(component.getFolder()).toBeNull();
    expect(component.readTrail(LogSubfolder.Memory, 'memory-trail.jsonl')).toBe('');
    expect(component.write(LogSubfolder.Reports, 'report.md', 'one')).toBeNull();
    expect(existsSync(join(logsFolder, OLD_PROFILE))).toBe(true);
    expect(existsSync(join(logsFolder, TRAIL))).toBe(false);
    component.unload();
  });
});
