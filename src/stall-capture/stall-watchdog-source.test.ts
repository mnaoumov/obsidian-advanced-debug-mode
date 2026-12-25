import { EventEmitter } from 'node:events';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Script } from 'node:vm';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type {
  StallWatchdogHandle,
  StallWatchdogOptions
} from './stall-watchdog-source.ts';

import { STALL_WATCHDOG_SOURCE } from './stall-watchdog-source.ts';

interface FakeCallFrame {
  readonly functionName: string;
  readonly location: FakeLocation;
  readonly url: string;
}

interface FakeLocation {
  readonly columnNumber: number;
  readonly lineNumber: number;
  readonly scriptId?: string;
}

interface HealthRecord {
  readonly heap: null | object;
  readonly heartbeatAgeInMilliseconds: number;
  readonly lastHeartbeat: string;
  readonly pausedInDebugger: boolean;
  readonly stallFile: null | string;
  readonly stuck: boolean;
  readonly stuckThresholdInMilliseconds: number;
  readonly time: string;
}

interface StallFileFrame {
  readonly functionName: string;
  readonly source: StallSource;
}

interface StallRecord {
  readonly captureIndex: number;
  readonly culprit: StallSource;
  readonly entryType: string;
  readonly error: null | string;
  readonly event?: string;
  readonly frames: readonly StallFileFrame[];
  readonly stalledForInMilliseconds: number;
  readonly stallFile?: string;
}

interface StallSource {
  readonly kind: string;
  readonly pluginId?: string;
  readonly url?: string;
}

const THRESHOLD_IN_MILLISECONDS = 30_000;
const PAUSE_TIMEOUT_IN_MILLISECONDS = 5000;
const HEARTBEAT_CHANNEL = 'advanced-debug-mode:stall-heartbeat';
const TRAIL_FILE_NAME = 'memory-trail.jsonl';
const HEALTH_FILE_NAME = 'health.json';
const HEAP_SAMPLE = { heapLimitBytes: 4000, time: '2026-12-21T10:00:00.000Z', totalHeapBytes: 2000, usedHeapBytes: 1000, usedPercent: 25 };

// Electron's `webContents` and `debugger` are Node.js event emitters, which the watchdog uses as such.
// eslint-disable-next-line unicorn/prefer-event-target -- Fakes of Electron's event emitters.
class FakeDebugger extends EventEmitter {
  public attached = true;
  public readonly commands: string[] = [];
  public isAttached(): boolean {
    return this.attached;
  }

  public pauseResult: () => Promise<unknown> = (): Promise<unknown> => Promise.resolve({});

  public sendCommand(method: string): Promise<unknown> {
    this.commands.push(method);
    return method === 'Debugger.pause' ? this.pauseResult() : Promise.resolve({});
  }
}

// eslint-disable-next-line unicorn/prefer-event-target -- Fakes of Electron's event emitters.
class FakeWebContents extends EventEmitter {
  public readonly debugger = new FakeDebugger();

  public beat(heapSample?: object): void {
    this.emit('ipc-message', {}, HEARTBEAT_CHANNEL, heapSample);
  }
}

const PROBE_FRAMES: FakeCallFrame[] = [
  { functionName: 'spin', location: { columnNumber: 4, lineNumber: 9 }, url: 'app://obsidian.md/_plugin/abc/my%20plugin?id=busy-plugin' },
  { functionName: 'wrapped', location: { columnNumber: 0, lineNumber: 1 }, url: 'plugin:advanced-debug-mode' },
  { functionName: 'trigger', location: { columnNumber: 0, lineNumber: 1 }, url: 'app://obsidian.md/app.js' }
];

describe('STALL_WATCHDOG_SOURCE', () => {
  let folder: string;
  let webContents: FakeWebContents;
  let handle: StallWatchdogHandle;

  function install(shouldKeepLogs = true): void {
    const installStallWatchdog = new Script(STALL_WATCHDOG_SOURCE).runInThisContext() as (options: Record<string, unknown> & StallWatchdogOptions) => StallWatchdogHandle;
    handle = installStallWatchdog({
      fs: { appendFileSync, mkdirSync, renameSync, rmSync, writeFileSync },
      healthFileName: HEALTH_FILE_NAME,
      heartbeatChannel: HEARTBEAT_CHANNEL,
      logsFolder: folder,
      memorySubfolder: 'memory',
      memoryTrailFileName: TRAIL_FILE_NAME,
      now: () => Date.now(),
      ownPluginId: 'advanced-debug-mode',
      path,
      pauseTimeoutInMilliseconds: PAUSE_TIMEOUT_IN_MILLISECONDS,
      shouldKeepLogs,
      stallSubfolder: 'freezes',
      thresholdInMilliseconds: THRESHOLD_IN_MILLISECONDS,
      timers: { clearInterval, clearTimeout, setInterval, setTimeout },
      webContents
    });
  }

  function readHealth(): HealthRecord {
    return JSON.parse(readFileSync(path.join(folder, HEALTH_FILE_NAME), 'utf-8')) as HealthRecord;
  }

  function readTrail(): StallRecord[] {
    return readFileSync(path.join(folder, 'memory', TRAIL_FILE_NAME), 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as StallRecord);
  }

  function readStallFiles(): StallRecord[] {
    const stallFolder = path.join(folder, 'freezes');
    return readdirSync(stallFolder).sort().map((name) => JSON.parse(readFileSync(path.join(stallFolder, name), 'utf-8')) as StallRecord);
  }

  function servePause(callFrames: FakeCallFrame[]): void {
    webContents.debugger.emit('message', {}, 'Debugger.paused', { callFrames, reason: 'other' });
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-21T10:00:00.000Z') });
    folder = mkdtempSync(path.join(tmpdir(), 'adm-stall-unit-'));
    webContents = new FakeWebContents();
    install();
  });

  afterEach(() => {
    handle.dispose();
    vi.useRealTimers();
    rmSync(folder, { force: true, recursive: true });
  });

  it('should not pause while the heartbeat comes', async () => {
    for (let second = 0; second < 60; second++) {
      webContents.beat();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(webContents.debugger.commands).not.toContain('Debugger.pause');
  });

  it('should pause, record the frames, resume and repeat every threshold while the stall lasts', async () => {
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    expect(webContents.debugger.commands).toEqual(['Debugger.pause']);
    servePause(PROBE_FRAMES);
    expect(webContents.debugger.commands).toEqual(['Debugger.pause', 'Debugger.resume']);

    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS - 2000);
    expect(webContents.debugger.commands.filter((command) => command === 'Debugger.pause')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    servePause(PROBE_FRAMES);

    const files = readStallFiles();
    expect(files).toHaveLength(2);
    expect(files[0]?.culprit).toEqual({ kind: 'plugin', pluginId: 'busy-plugin' });
    expect(files[0]?.stalledForInMilliseconds).toBe(THRESHOLD_IN_MILLISECONDS);
    expect(files[1]?.captureIndex).toBe(2);
    expect(files[1]?.stalledForInMilliseconds).toBe(2 * THRESHOLD_IN_MILLISECONDS);
    expect(files[0]?.frames.map((frame) => frame.source)).toEqual([
      { kind: 'plugin', pluginId: 'busy-plugin' },
      { kind: 'plugin', pluginId: 'advanced-debug-mode' },
      { kind: 'obsidian' }
    ]);

    const trail = readTrail();
    expect(trail).toHaveLength(2);
    expect(trail[0]?.event).toBe('stall: renderer blocked 30 s, capture 1, running plugin busy-plugin at spin (app://obsidian.md/_plugin/abc/my%20plugin?id=busy-plugin:10:5)');
    expect(trail[0]?.stallFile).toBe('freezes/stall-2026-12-21T10-00-30.000Z.json');

    webContents.beat();
    const ended = readTrail()[2];
    expect(ended?.entryType).toBe('stall-ended');
    expect(ended?.event).toBe('stall ended: renderer blocked 60 s, 2 capture(s)');
  });

  it('should capture nothing while the logs are off, and still keep the health file', async () => {
    handle.dispose();
    install(false);
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);

    expect(webContents.debugger.commands).toEqual([]);
    expect(readHealth().stuck).toBe(true);
    webContents.beat();
    expect(readdirSync(folder)).toEqual([HEALTH_FILE_NAME]);
  });

  it('should name a frame\'s script from the scriptParsed events when the frame carries no URL', async () => {
    webContents.debugger.emit('message', {}, 'Debugger.scriptParsed', { scriptId: '42', url: 'plugin:busy-plugin' });
    webContents.debugger.emit('message', {}, 'Debugger.scriptParsed', { scriptId: '43', url: '' });
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    webContents.debugger.emit('message', {}, 'Debugger.paused', {
      callFrames: [
        { functionName: 'eval', location: { columnNumber: 0, lineNumber: 0, scriptId: '43' }, url: '' },
        { functionName: 'spin', location: { columnNumber: 0, lineNumber: 0, scriptId: '42' }, url: '' }
      ]
    });
    const [file] = readStallFiles();
    expect(file?.culprit).toEqual({ kind: 'plugin', pluginId: 'busy-plugin' });
    expect(file?.frames.map((frame) => frame.source.kind)).toEqual(['unknown', 'plugin']);
  });

  it('should name this plugin only when no other plugin frame is on the stack', async () => {
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    servePause(PROBE_FRAMES.slice(1));
    expect(readStallFiles()[0]?.culprit).toEqual({ kind: 'plugin', pluginId: 'advanced-debug-mode' });
  });

  it('should name Obsidian or a script URL when no plugin frame is on the stack', async () => {
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    servePause([{ functionName: '', location: { columnNumber: 0, lineNumber: 0 }, url: '' }, ...PROBE_FRAMES.slice(2)]);
    expect(readStallFiles()[0]?.culprit).toEqual({ kind: 'obsidian' });
  });

  it('should write the capture without frames when the pause is not served', async () => {
    webContents.debugger.pauseResult = (): Promise<unknown> =>
      new Promise(() => {
        // Never settles, like a renderer that cannot be interrupted.
      });
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS + PAUSE_TIMEOUT_IN_MILLISECONDS);
    const [file] = readStallFiles();
    expect(file?.error).toBe('Debugger.pause was not served within 5000 ms');
    expect(file?.frames).toEqual([]);
    expect(readTrail()[0]?.event).toContain('no stack: Debugger.pause was not served');
  });

  it('should write the failure when the pause is refused', async () => {
    webContents.debugger.pauseResult = (): Promise<unknown> => Promise.reject(new Error('Debugger agent is not enabled'));
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    expect(readStallFiles()[0]?.error).toBe('Debugger.pause failed: Debugger agent is not enabled');
  });

  it('should write the failure when the debugger is not attached', async () => {
    webContents.debugger.attached = false;
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    expect(readStallFiles()[0]?.error).toBe('the debugger is not attached');
    expect(webContents.debugger.commands).toEqual([]);
  });

  it('should leave a pause someone else made alone', async () => {
    servePause(PROBE_FRAMES);
    await vi.advanceTimersByTimeAsync(2 * THRESHOLD_IN_MILLISECONDS);
    expect(webContents.debugger.commands).toEqual([]);

    webContents.debugger.emit('message', {}, 'Debugger.resumed', {});
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    expect(webContents.debugger.commands).toEqual(['Debugger.pause']);
  });

  it('should stop on a reload and disable the Debugger domain', async () => {
    webContents.emit('did-start-navigation', {}, 'app://obsidian.md/index.html', false, true);
    await vi.advanceTimersByTimeAsync(2 * THRESHOLD_IN_MILLISECONDS);
    expect(webContents.debugger.commands).toEqual(['Debugger.disable']);
    expect(webContents.listenerCount('ipc-message')).toBe(0);
  });

  it('should read the navigation details object of newer Electron versions', async () => {
    webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    expect(webContents.listenerCount('ipc-message')).toBe(1);
    webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(webContents.listenerCount('ipc-message')).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
  });

  it('should stop when the renderer goes away or the debugger detaches', async () => {
    webContents.emit('render-process-gone');
    await vi.advanceTimersByTimeAsync(2 * THRESHOLD_IN_MILLISECONDS);
    expect(webContents.debugger.commands).toEqual([]);
    expect(webContents.debugger.listenerCount('message')).toBe(0);
  });

  it('should rewrite the health file every 5 s, with the heartbeat age and the newest heap sample', async () => {
    expect(readHealth()).toEqual({
      heap: null,
      heartbeatAgeInMilliseconds: 0,
      lastHeartbeat: '2026-12-21T10:00:00.000Z',
      pausedInDebugger: false,
      stallFile: null,
      stuck: false,
      stuckThresholdInMilliseconds: THRESHOLD_IN_MILLISECONDS,
      time: '2026-12-21T10:00:00.000Z'
    });

    webContents.beat(HEAP_SAMPLE);
    await vi.advanceTimersByTimeAsync(4000);
    expect(readHealth().time).toBe('2026-12-21T10:00:00.000Z');
    await vi.advanceTimersByTimeAsync(1000);
    expect(readHealth()).toMatchObject({ heap: HEAP_SAMPLE, heartbeatAgeInMilliseconds: 5000, stuck: false, time: '2026-12-21T10:00:05.000Z' });
    expect(readdirSync(folder)).toEqual([HEALTH_FILE_NAME]);
  });

  it('should report a stuck renderer with its stall file, keep moving, and report it healthy once the heartbeat is back', async () => {
    webContents.beat(HEAP_SAMPLE);
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS - 1000);
    expect(readHealth().stuck).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(readHealth()).toMatchObject({ heartbeatAgeInMilliseconds: THRESHOLD_IN_MILLISECONDS, stallFile: null, stuck: true });

    servePause(PROBE_FRAMES);
    expect(readHealth()).toMatchObject({ heap: HEAP_SAMPLE, stallFile: 'freezes/stall-2026-12-21T10-00-30.000Z.json', stuck: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(readHealth()).toMatchObject({ heartbeatAgeInMilliseconds: THRESHOLD_IN_MILLISECONDS + 10_000, stuck: true, time: '2026-12-21T10:00:40.000Z' });

    webContents.beat(HEAP_SAMPLE);
    expect(readHealth()).toMatchObject({ heartbeatAgeInMilliseconds: 0, stallFile: null, stuck: false, time: '2026-12-21T10:00:40.000Z' });
  });

  it('should not report a renderer paused on a breakpoint as stuck', async () => {
    servePause(PROBE_FRAMES);
    await vi.advanceTimersByTimeAsync(2 * THRESHOLD_IN_MILLISECONDS);
    expect(readHealth()).toMatchObject({ heartbeatAgeInMilliseconds: 2 * THRESHOLD_IN_MILLISECONDS, pausedInDebugger: true, stuck: false });
  });

  it('should remove the health file when it stops', () => {
    handle.dispose();
    expect(existsSync(path.join(folder, HEALTH_FILE_NAME))).toBe(false);
  });

  it('should keep watching when the health file cannot be written, and log it once', async () => {
    // The watchdog runs in the main context, whose console is not this test context's.
    const mainConsole = new Script('console').runInThisContext() as Console;
    const consoleError = vi.spyOn(mainConsole, 'error').mockImplementation(() => undefined);
    handle.dispose();
    // A folder in the file's place: neither the rename nor the removal can work.
    mkdirSync(path.join(folder, HEALTH_FILE_NAME));
    install();
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    expect(webContents.debugger.commands).toEqual(['Debugger.pause']);
    handle.dispose();
    expect(consoleError).toHaveBeenCalledExactlyOnceWith('[advanced-debug-mode] Could not write the stall capture', expect.anything());
    consoleError.mockRestore();
  });

  it('should ignore other IPC channels and other debugger events', async () => {
    webContents.emit('ipc-message', {}, 'another-channel');
    webContents.debugger.emit('message', {}, 'Debugger.scriptParsed', {});
    await vi.advanceTimersByTimeAsync(THRESHOLD_IN_MILLISECONDS);
    expect(webContents.debugger.commands).toEqual(['Debugger.pause']);
  });
});
