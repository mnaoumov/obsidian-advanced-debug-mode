import type {
  PluginNoticeComponent,
  PluginNoticeComponentShowNoticeOptions
} from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type {
  App,
  Command
} from 'obsidian';
import type { Mock } from 'vitest';

import { createNoticeButtons } from '@mnaoumov/obsidian-lib/notice-buttons';
import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import { join } from 'node:path';
import { Events } from 'obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { PluginSettings } from '../settings/plugin-settings.ts';
import type { SamplingHeapProfile } from './allocation-profile.ts';
import type { MemoryMonitorSessionState } from './desktop-memory-monitor-component.ts';
import type { HeapProfilerClient } from './heap-profiler-client.ts';

import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { DesktopMemoryMonitorComponent } from './desktop-memory-monitor-component.ts';
import { BYTES_IN_MEGABYTE } from './memory-monitor.ts';

const GIGABYTE = 1024 * BYTES_IN_MEGABYTE;
const LIMIT = 4 * GIGABYTE;
const DEFAULT_FOLDER = join('tmp', 'diagnostics');
const START_TIME = 1_000_000;
const INTERVAL_IN_SECONDS = 10;
const MILLISECONDS_IN_SECOND = 1000;
const MEMORY_TRAIL_FILE_NAME = 'memory-trail.jsonl';
// Longer than the pause before a snapshot, shorter than the sample interval.
const PAINT_DELAY_IN_MILLISECONDS = 200;

interface Harness {
  readonly appendedLines: string[];
  readonly commands: MockCommands;
  readonly component: DesktopMemoryMonitorComponent;
  readonly disablePluginAndSave: Mock<(id: string) => Promise<void>>;
  readonly executeCommand: Mock<(command: Command) => boolean>;
  readonly fs: MockFs;
  readonly heap: MutableHeap;
  readonly metadataCache: Events;
  readonly now: MutableClock;
  readonly onStatusBarClick: Mock<() => void>;
  readonly sessionState: MemoryMonitorSessionState;
  readonly showNotice: Mock;
  readonly statusBarItem: HTMLElement;
  readonly v8: MockV8;
  readonly vault: Events;
}

interface HarnessOptions {
  readonly freeBytes?: number;
  readonly freeMemoryBytes?: null | number;
  readonly heapProfilerClient?: HeapProfilerClient | null;
  readonly settings?: Partial<PluginSettings>;
  readonly trailSize?: number;
}

interface MockCommands {
  readonly executeCommand: Mock<(command: Command) => boolean>;
}

interface MockFs {
  readonly appendFileSync: Mock;
  readonly mkdirSync: Mock;
  readonly renameSync: Mock;
  readonly statfsSync: Mock;
  readonly statSync: Mock;
  readonly writeFileSync: Mock;
}

interface MockHeapProfilerClient {
  readonly client: HeapProfilerClient;
  readonly collectGarbage: Mock<() => Promise<void>>;
  readonly startSampling: Mock<() => Promise<void>>;
  readonly stopSampling: Mock<() => Promise<SamplingHeapProfile>>;
}

interface MockV8 {
  readonly getHeapSpaceStatistics: Mock;
  readonly getHeapStatistics: Mock;
  readonly writeHeapSnapshot: Mock;
}

interface MutableClock {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The tests move the clock.
  value: number;
}

interface MutableHeap {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The tests grow and shrink the heap.
  usedBytes: number;
}

function createHarness(options: HarnessOptions = {}): Harness {
  type DesktopMemoryMonitorComponentParams = ConstructorParameters<typeof DesktopMemoryMonitorComponent>[0];
  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: { loadData: vi.fn().mockResolvedValue(null), saveData: vi.fn().mockResolvedValue(undefined) },
    pluginEventSource: strictProxy<PluginEventSource>({})
  });
  vi.spyOn(pluginSettingsComponent, 'settings', 'get').mockReturnValue({
    ...pluginSettingsComponent.defaultSettings,
    memorySampleIntervalInSeconds: INTERVAL_IN_SECONDS,
    shouldMonitorMemory: true,
    ...options.settings
  });

  const heap: MutableHeap = { usedBytes: GIGABYTE };
  const now: MutableClock = { value: START_TIME };
  const appendedLines: string[] = [];
  const fs: MockFs = {
    appendFileSync: vi.fn((_path: string, data: string) => {
      appendedLines.push(data);
    }),
    mkdirSync: vi.fn(),
    renameSync: vi.fn(),
    statfsSync: vi.fn(() => ({ bavail: options.freeBytes ?? 100 * GIGABYTE, bsize: 1 })),
    statSync: vi.fn(() => options.trailSize === undefined ? undefined : { size: options.trailSize }),
    writeFileSync: vi.fn()
  };
  /* eslint-disable camelcase -- V8's own field names. */
  const v8: MockV8 = {
    getHeapSpaceStatistics: vi.fn(() => [
      { space_name: 'new_space', space_used_size: BYTES_IN_MEGABYTE },
      { space_name: 'old_space', space_used_size: heap.usedBytes }
    ]),
    getHeapStatistics: vi.fn(() => ({
      external_memory: 0,
      heap_size_limit: LIMIT,
      total_heap_size: heap.usedBytes,
      used_heap_size: heap.usedBytes
    })),
    writeHeapSnapshot: vi.fn((filePath: string) => filePath)
  };
  /* eslint-enable camelcase -- V8's own field names. */
  // Like Obsidian's own: runs the callback and drops what it returns.
  const commands: MockCommands = {
    executeCommand: vi.fn<(command: Command) => boolean>((command) => {
      command.callback?.();
      return true;
    })
  };
  const vault = new Events();
  const metadataCache = new Events();
  const disablePluginAndSave = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);
  const plugins = { disablePluginAndSave, manifests: { 'busy-plugin': { name: 'Busy Plugin' } } };
  const statusBarItem = createDiv();
  document.body.append(statusBarItem);
  const onStatusBarClick = vi.fn<() => void>();
  const showNotice = vi.fn();
  const sessionState: MemoryMonitorSessionState = { hasWrittenCriticalSnapshot: false };

  const component = new DesktopMemoryMonitorComponent({
    addStatusBarItem: (): HTMLElement => statusBarItem,
    app: castTo<App>({ commands, metadataCache, plugins, vault }),
    fs: castTo<DesktopMemoryMonitorComponentParams['fs']>(fs),
    getFreeMemoryInBytes: (): null | number => options.freeMemoryBytes === undefined ? 64 * GIGABYTE : options.freeMemoryBytes,
    getResidentSetSizeInBytes: (): number => 2 * GIGABYTE,
    heapProfilerClient: options.heapProfilerClient ?? null,
    logsFolder: DEFAULT_FOLDER,
    now: (): number => now.value,
    onStatusBarClick,
    path: { join },
    pluginId: 'advanced-debug-mode',
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice }),
    pluginSettingsComponent,
    sessionState,
    v8: castTo<DesktopMemoryMonitorComponentParams['v8']>(v8)
  });

  return {
    appendedLines,
    commands,
    component,
    disablePluginAndSave,
    executeCommand: commands.executeCommand,
    fs,
    heap,
    metadataCache,
    now,
    onStatusBarClick,
    sessionState,
    showNotice,
    statusBarItem,
    v8,
    vault
  };
}

const PROFILE: SamplingHeapProfile = {
  head: {
    callFrame: { functionName: '(root)', url: '' },
    children: [
      {
        callFrame: { functionName: 'churn', url: 'plugin:busy-plugin' },
        children: [],
        selfSize: 3 * BYTES_IN_MEGABYTE
      },
      {
        callFrame: { functionName: 'render', url: 'app://obsidian.md/app.js' },
        children: [],
        selfSize: BYTES_IN_MEGABYTE
      }
    ],
    selfSize: 0
  }
};

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function createDeferred(): Deferred {
  const resolvers: (() => void)[] = [];
  const promise = new Promise<void>((resolvePromise) => {
    resolvers.push(resolvePromise);
  });
  return {
    promise,
    resolve(): void {
      for (const resolvePromise of resolvers) {
        resolvePromise();
      }
    }
  };
}

function createHeapProfilerClient(): MockHeapProfilerClient {
  const startSampling = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const stopSampling = vi.fn<() => Promise<SamplingHeapProfile>>().mockResolvedValue(PROFILE);
  const collectGarbage = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  return { client: { collectGarbage, startSampling, stopSampling }, collectGarbage, startSampling, stopSampling };
}

// The samples run on the component's interval, so a test takes one by moving the fake clock a whole interval on.
function sampleNow(): void {
  vi.advanceTimersByTime(INTERVAL_IN_SECONDS * MILLISECONDS_IN_SECOND);
}

describe('DesktopMemoryMonitorComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.empty();
  });

  it('should do nothing on load while the monitor is off', () => {
    const { appendedLines, component, statusBarItem } = createHarness({ settings: { shouldMonitorMemory: false } });

    component.load();

    expect(statusBarItem.textContent).toBe('');
    expect(appendedLines).toEqual([]);
    component.unload();
  });

  it('should show the heap in the status bar, write the trail, and sample on the interval', () => {
    const { appendedLines, component, fs, heap, onStatusBarClick, statusBarItem } = createHarness();

    component.load();

    expect(statusBarItem.textContent).toBe('Heap 1.00 GB / 4.00 GB (25%)');
    expect(statusBarItem.hasClass('advanced-debug-mode-memory-status')).toBe(true);
    expect(fs.appendFileSync).toHaveBeenCalledWith(join(DEFAULT_FOLDER, MEMORY_TRAIL_FILE_NAME), expect.any(String));
    expect(JSON.parse(appendedLines[0] ?? '')).toMatchObject({ event: 'start', usedHeapBytes: GIGABYTE });

    heap.usedBytes = 2 * GIGABYTE;
    vi.advanceTimersByTime(INTERVAL_IN_SECONDS * MILLISECONDS_IN_SECOND);
    expect(statusBarItem.textContent).toBe('Heap 2.00 GB / 4.00 GB (50%)');
    expect(appendedLines).toHaveLength(2);
    expect(component.getHistory()).toHaveLength(2);

    statusBarItem.click();
    expect(onStatusBarClick).toHaveBeenCalledOnce();

    component.unload();
    expect(statusBarItem.isConnected).toBe(false);
  });

  it('should write an event another component reports to the trail, with a sample', () => {
    const { appendedLines, component } = createHarness();
    component.load();

    component.recordEvent('long stack traces paused');

    expect(JSON.parse(appendedLines.at(-1) ?? '')).toMatchObject({ event: 'long stack traces paused', usedHeapBytes: GIGABYTE });
    component.unload();
  });

  it('should name the last command in the samples, and say that a synchronous one has ended', () => {
    const { commands, component, executeCommand, now } = createHarness();
    component.load();
    expect(component.getHistory().at(-1)?.activity).toBe('');

    const callback = vi.fn();
    const command = castTo<Command>({ callback, id: 'app:reload' });
    commands.executeCommand(command);
    expect(executeCommand).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenCalledOnce();
    // The command object Obsidian holds is left as it was.
    expect(command.callback).toBe(callback);

    const SECONDS = 3;
    now.value += SECONDS * MILLISECONDS_IN_SECOND;
    sampleNow();
    expect(component.getHistory().at(-1)?.activity).toBe('command app:reload ended 3s ago (ran 0s)');
    component.unload();
  });

  it('should say that an async command still runs until its promise settles', async () => {
    const { commands, component, now } = createHarness();
    component.load();

    const { promise, resolve } = createDeferred();
    commands.executeCommand(castTo<Command>({ callback: async () => promise, id: 'plugin:check-consistency' }));

    const RUN_SECONDS = 42;
    now.value += RUN_SECONDS * MILLISECONDS_IN_SECOND;
    sampleNow();
    expect(component.getHistory().at(-1)?.activity).toBe('command plugin:check-consistency running 42s');

    const MORE_SECONDS = 38;
    now.value += MORE_SECONDS * MILLISECONDS_IN_SECOND;
    resolve();
    await promise;
    await noopAsync();
    await noopAsync();

    const AFTER_SECONDS = 300;
    now.value += AFTER_SECONDS * MILLISECONDS_IN_SECOND;
    sampleNow();
    expect(component.getHistory().at(-1)?.activity).toBe('command plugin:check-consistency ended 300s ago (ran 80s)');
    component.unload();
  });

  it('should count the vault events since the previous sample, and stop counting on unload', () => {
    const { appendedLines, component, metadataCache, vault } = createHarness();
    component.load();

    vault.trigger('create');
    vault.trigger('modify');
    vault.trigger('modify');
    const DELETES = 250;
    for (let index = 0; index < DELETES; index++) {
      vault.trigger('delete');
    }
    vault.trigger('rename');
    metadataCache.trigger('changed');
    sampleNow();
    expect(component.getHistory().at(-1)?.vaultEvents).toEqual({ create: 1, delete: 250, metadataChanged: 1, modify: 2, rename: 1 });
    expect(JSON.parse(appendedLines.at(-1) ?? '')).toMatchObject({ vaultEvents: { create: 1, delete: 250, metadataChanged: 1, modify: 2, rename: 1 } });

    sampleNow();
    expect(component.getHistory().at(-1)?.vaultEvents).toEqual({ create: 0, delete: 0, metadataChanged: 0, modify: 0, rename: 0 });

    component.unload();
    vault.trigger('delete');
    component.load();
    expect(component.getHistory().at(-1)?.vaultEvents).toEqual({ create: 0, delete: 0, metadataChanged: 0, modify: 0, rename: 0 });
    component.unload();
  });

  it('should warn once on crossing the warning threshold', () => {
    const { component, heap, showNotice } = createHarness();
    component.load();

    heap.usedBytes = 3 * GIGABYTE;
    sampleNow();
    sampleNow();

    expect(showNotice).toHaveBeenCalledOnce();
    expect(showNotice).toHaveBeenCalledWith('Heap at 75% of its limit (3.00 GB). Details in the console. Turn on "Sample allocations" to name the plugin behind it.');
    expect(console.warn).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledWith(
      'Memory Warning: heap Heap 3.00 GB / 4.00 GB (75%)',
      expect.objectContaining({
        growthPerMinute: null,
        heapSpaces: [{ space: 'old_space', used: '3.00 GB' }, { space: 'new_space', used: '1 MB' }]
      })
    );
    component.unload();
  });

  it('should report the growth rate when the history spans time', () => {
    const { component, heap, now } = createHarness();
    component.load();

    now.value += 60_000;
    heap.usedBytes = 3 * GIGABYTE;
    sampleNow();

    expect(console.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ growthPerMinute: '2.00 GB/min' }));
    component.unload();
  });

  it('should write one heap snapshot per session at the critical threshold when that is on', async () => {
    const { client, collectGarbage } = createHeapProfilerClient();
    const { component, heap, sessionState, showNotice, statusBarItem, v8 } = createHarness({
      heapProfilerClient: client,
      settings: { memoryCriticalThresholdInPercent: 40, memoryWarningThresholdInPercent: 30, shouldWriteHeapSnapshotOnCritical: true }
    });
    // Most of a churning heap is garbage.
    collectGarbage.mockImplementation(() => {
      heap.usedBytes = 0.5 * GIGABYTE;
      return noopAsync();
    });
    component.load();

    heap.usedBytes = 1.8 * GIGABYTE;
    sampleNow();
    await vi.advanceTimersByTimeAsync(PAINT_DELAY_IN_MILLISECONDS);

    expect(statusBarItem.hasClass('advanced-debug-mode-memory-status-critical')).toBe(true);
    expect(sessionState.hasWrittenCriticalSnapshot).toBe(true);
    expect(v8.writeHeapSnapshot).toHaveBeenCalledOnce();
    expect(v8.writeHeapSnapshot).toHaveBeenCalledWith(expect.stringMatching(/heap-.*-critical\.heapsnapshot$/));
    expect(showNotice).toHaveBeenCalledWith(expect.stringContaining('Obsidian may crash. Writing a heap snapshot.'));

    heap.usedBytes = GIGABYTE;
    sampleNow();
    heap.usedBytes = 1.8 * GIGABYTE;
    sampleNow();
    await vi.advanceTimersByTimeAsync(PAINT_DELAY_IN_MILLISECONDS);
    expect(v8.writeHeapSnapshot).toHaveBeenCalledOnce();
    component.unload();
  });

  it('should only warn at the critical threshold when the snapshot is off', () => {
    const { component, heap, showNotice, v8 } = createHarness();
    component.load();

    heap.usedBytes = 3.8 * GIGABYTE;
    sampleNow();

    expect(showNotice).toHaveBeenCalledWith('Heap at 95% of its limit (3.80 GB): Obsidian may crash. Details in the console. Turn on "Sample allocations" to name the plugin behind it.');
    expect(v8.writeHeapSnapshot).not.toHaveBeenCalled();
    component.unload();
  });

  it('should log a failed critical snapshot', async () => {
    const { component, heap, v8 } = createHarness({
      settings: { memoryCriticalThresholdInPercent: 20, memoryWarningThresholdInPercent: 10, shouldWriteHeapSnapshotOnCritical: true }
    });
    v8.writeHeapSnapshot.mockImplementation(() => {
      throw new Error('disk full');
    });
    heap.usedBytes = 0.1 * GIGABYTE;
    component.load();

    heap.usedBytes = GIGABYTE;
    sampleNow();
    await vi.advanceTimersByTimeAsync(PAINT_DELAY_IN_MILLISECONDS);

    expect(console.error).toHaveBeenCalledWith('Could not write the heap snapshot', expect.anything());
    component.unload();
  });

  it('should rotate a trail that grew past its limit', () => {
    const { component, fs } = createHarness({ trailSize: 11 * BYTES_IN_MEGABYTE });
    component.load();

    const trailPath = join(DEFAULT_FOLDER, MEMORY_TRAIL_FILE_NAME);
    expect(fs.renameSync).toHaveBeenCalledWith(trailPath, `${trailPath}.1`);
    component.unload();
  });

  it('should not write the trail while the logs are off', () => {
    const { appendedLines, component } = createHarness({ settings: { shouldKeepLogs: false } });
    component.load();

    expect(appendedLines).toEqual([]);
    expect(component.getTrailFilePath()).toBeNull();
    expect(component.getHistory()).toHaveLength(1);
    component.unload();
  });

  it('should log a trail failure only once', () => {
    const { component, fs } = createHarness();
    fs.appendFileSync.mockImplementation(() => {
      throw new Error('read-only');
    });
    component.load();
    sampleNow();

    expect(console.error).toHaveBeenCalledOnce();
    component.unload();
  });

  it('should write no critical snapshot while the logs are off', async () => {
    const { component, heap, v8 } = createHarness({
      settings: { memoryCriticalThresholdInPercent: 40, memoryWarningThresholdInPercent: 30, shouldKeepLogs: false, shouldWriteHeapSnapshotOnCritical: true }
    });
    component.load();

    heap.usedBytes = 1.8 * GIGABYTE;
    sampleNow();
    await vi.advanceTimersByTimeAsync(PAINT_DELAY_IN_MILLISECONDS);

    expect(v8.writeHeapSnapshot).not.toHaveBeenCalled();
    component.unload();
  });

  describe('takeHeapSnapshot', () => {
    it('should write the snapshot to the logs folder and say where', async () => {
      const { appendedLines, component, showNotice } = createHarness();
      component.load();

      const promise = component.takeHeapSnapshot('manual');
      await vi.advanceTimersByTimeAsync(PAINT_DELAY_IN_MILLISECONDS);
      const filePath = await promise;

      expect(filePath).toMatch(/heap-.*-manual\.heapsnapshot$/);
      expect(showNotice).toHaveBeenLastCalledWith(`Heap snapshot written to ${String(filePath)}. Open it in DevTools, Memory tab, Load.`);
      expect(JSON.parse(appendedLines.at(-1) ?? '')).toMatchObject({ event: `snapshot ${String(filePath)}` });
      component.unload();
    });

    it('should skip the snapshot without room on the disk', async () => {
      const { component, showNotice, v8 } = createHarness({ freeBytes: GIGABYTE });

      expect(await component.takeHeapSnapshot('manual')).toBeNull();
      expect(v8.writeHeapSnapshot).not.toHaveBeenCalled();
      expect(showNotice).toHaveBeenCalledWith('Heap snapshot skipped: a snapshot of 1.00 GB of heap can take 6.50 GB on the disk, and 1.00 GB is free.');
    });

    it('should skip the snapshot of a live heap past the size V8 can list, and say so in the trail', async () => {
      const { appendedLines, component, heap, showNotice, v8 } = createHarness();
      component.load();
      heap.usedBytes = 1.6 * GIGABYTE;

      expect(await component.takeHeapSnapshot('critical')).toBeNull();
      expect(v8.writeHeapSnapshot).not.toHaveBeenCalled();
      expect(showNotice).toHaveBeenCalledWith(
        'Heap snapshot skipped: the heap holds 1.60 GB, and a snapshot of more than 1.00 GB can crash Obsidian.'
      );
      expect(JSON.parse(appendedLines.at(-1) ?? '')).toMatchObject({
        event: 'snapshot skipped: the heap holds 1.60 GB, and a snapshot of more than 1.00 GB can crash Obsidian'
      });
      component.unload();
    });

    it('should judge the heap left after a collection', async () => {
      const { client, collectGarbage } = createHeapProfilerClient();
      const { component, heap, v8 } = createHarness({ heapProfilerClient: client });
      heap.usedBytes = 3 * GIGABYTE;
      collectGarbage.mockImplementation(() => {
        heap.usedBytes = 0.5 * GIGABYTE;
        return noopAsync();
      });

      const promise = component.takeHeapSnapshot('manual');
      await vi.advanceTimersByTimeAsync(PAINT_DELAY_IN_MILLISECONDS);

      expect(await promise).not.toBeNull();
      expect(v8.writeHeapSnapshot).toHaveBeenCalledOnce();
    });

    it('should count the garbage as heap when the collection fails', async () => {
      const { client, collectGarbage } = createHeapProfilerClient();
      const { component, heap, v8 } = createHarness({ heapProfilerClient: client });
      heap.usedBytes = 3 * GIGABYTE;
      collectGarbage.mockRejectedValue(new Error('detached'));

      expect(await component.takeHeapSnapshot('manual')).toBeNull();
      expect(v8.writeHeapSnapshot).not.toHaveBeenCalled();
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('Could not collect garbage'), expect.anything());
    });

    it('should skip the snapshot without the memory to build it', async () => {
      const { component, showNotice, v8 } = createHarness({ freeMemoryBytes: 14 * GIGABYTE });

      expect(await component.takeHeapSnapshot('manual')).toBeNull();
      expect(v8.writeHeapSnapshot).not.toHaveBeenCalled();
      expect(showNotice).toHaveBeenCalledWith('Heap snapshot skipped: a snapshot of 1.00 GB of heap can take 22.00 GB of memory, and 14.00 GB is free.');
    });

    it('should write an allocation profile in place of a snapshot that does not fit, while sampling', async () => {
      const { client, stopSampling } = createHeapProfilerClient();
      const { component, fs, heap, showNotice } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);
      heap.usedBytes = 2.5 * GIGABYTE;

      expect(await component.takeHeapSnapshot('critical')).toBeNull();
      expect(showNotice).toHaveBeenCalledWith(expect.stringContaining('Writing an allocation profile instead.'));
      expect(stopSampling).toHaveBeenCalledOnce();
      expect(fs.writeFileSync).toHaveBeenCalledWith(expect.stringMatching(/allocations-.*-critical\.heapprofile$/), JSON.stringify(PROFILE));
      component.unload();
    });

    it('should report a folder it cannot prepare', async () => {
      const { component, fs, showNotice } = createHarness();
      fs.mkdirSync.mockImplementation(() => {
        throw new Error('denied');
      });

      expect(await component.takeHeapSnapshot('manual')).toBeNull();
      expect(showNotice).toHaveBeenCalledWith(`Could not prepare the heap snapshot folder ${DEFAULT_FOLDER}. See the console.`);
    });
  });

  describe('allocation sampling', () => {
    it('should start sampling on load when that is on, and stop on unload', async () => {
      const { client, startSampling, stopSampling } = createHeapProfilerClient();
      const { component } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });

      component.load();
      await vi.advanceTimersByTimeAsync(0);
      expect(startSampling).toHaveBeenCalledOnce();
      expect(component.isAllocationSamplingActive()).toBe(true);

      component.unload();
      expect(stopSampling).toHaveBeenCalledOnce();
      expect(component.isAllocationSamplingActive()).toBe(false);
    });

    it('should not sample while that is off', async () => {
      const { client, startSampling } = createHeapProfilerClient();
      const { component, showNotice } = createHarness({ heapProfilerClient: client });

      component.load();
      await vi.advanceTimersByTimeAsync(0);
      expect(startSampling).not.toHaveBeenCalled();
      expect(await component.writeAllocationProfile('manual')).toBeNull();
      expect(showNotice).toHaveBeenCalledWith('The allocation sampler is not running. Turn on "Sample allocations" in the settings.');
      component.unload();
    });

    it('should say when the profiler cannot be reached', () => {
      const { component } = createHarness({ settings: { shouldSampleAllocations: true } });

      component.load();
      expect(console.warn).toHaveBeenCalledWith('The allocation sampler cannot start: the sampling heap profiler is not reachable in this window.');
      component.unload();
    });

    it('should stop a sampler that started after the component unloaded', async () => {
      const { client, stopSampling } = createHeapProfilerClient();
      const { component } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });

      component.load();
      component.unload();
      await vi.advanceTimersByTimeAsync(0);
      expect(stopSampling).toHaveBeenCalledOnce();
      expect(component.isAllocationSamplingActive()).toBe(false);
    });

    it('should log a sampler that cannot stop, on unload and after a late start', async () => {
      const { client, stopSampling } = createHeapProfilerClient();
      stopSampling.mockRejectedValue(new Error('detached'));
      const { component } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });

      component.load();
      await vi.advanceTimersByTimeAsync(0);
      component.unload();
      await vi.advanceTimersByTimeAsync(0);
      expect(console.error).toHaveBeenCalledTimes(1);

      component.load();
      component.unload();
      await vi.advanceTimersByTimeAsync(0);
      expect(console.error).toHaveBeenCalledTimes(2);
      expect(console.error).toHaveBeenCalledWith('Could not stop the allocation sampler', expect.anything());
    });

    it('should log a sampler that cannot start', async () => {
      const { client, startSampling } = createHeapProfilerClient();
      startSampling.mockRejectedValue(new Error('attached elsewhere'));
      const { component } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });

      component.load();
      await vi.advanceTimersByTimeAsync(0);
      expect(console.error).toHaveBeenCalledWith('Could not start the allocation sampler', expect.anything());
      expect(component.isAllocationSamplingActive()).toBe(false);
      component.unload();
    });

    it('should write the profile, name the sources in the trail and restart the window', async () => {
      const { client, startSampling } = createHeapProfilerClient();
      const { appendedLines, component, fs, showNotice } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);

      const filePath = await component.writeAllocationProfile('manual');
      await vi.advanceTimersByTimeAsync(0);

      expect(filePath).toMatch(/allocations-.*-manual\.heapprofile$/);
      expect(fs.writeFileSync).toHaveBeenCalledWith(filePath, JSON.stringify(PROFILE));
      expect(JSON.parse(appendedLines.at(-1) ?? '')).toMatchObject({
        event: `allocations ${String(filePath)}: plugin:busy-plugin 3 MB (75%), Obsidian 1 MB (25%)`
      });
      const [fragment] = castTo<[DocumentFragment]>(showNotice.mock.calls[0]);
      expect(fragment.textContent).toBe(`Allocation profile written to ${String(filePath)}. Allocated by: Busy Plugin 3 MB (75%), Obsidian 1 MB (25%).`);
      expect(fragment.querySelector('code')?.textContent).toBe('Busy Plugin');
      expect(startSampling).toHaveBeenCalledTimes(2);
      expect(component.isAllocationSamplingActive()).toBe(true);
      component.unload();
    });

    it('should name the plugin that allocated most, and disable it only when its button is pressed', async () => {
      const { client } = createHeapProfilerClient();
      const { component, disablePluginAndSave, now, showNotice } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);
      now.value += 14 * 60_000;

      await component.writeAllocationProfile('manual');

      // The first notice says where the profile is; the second names the culprit.
      const [fragment, options] = castTo<[DocumentFragment, PluginNoticeComponentShowNoticeOptions]>(showNotice.mock.calls[1]);
      expect(options).toEqual({ buttons: expect.any(Array) as unknown, shouldHideOnClick: false });
      const container = createDiv();
      container.append(fragment, createNoticeButtons({ buttons: options.buttons ?? [], hideNotice: noop }));
      expect(container.textContent).toContain('Busy Plugin allocated 75% (3 MB) of the memory sampled over the last 14 min.');
      expect(disablePluginAndSave).not.toHaveBeenCalled();

      const button = container.querySelector('button');
      expect(button?.textContent).toBe('Disable Busy Plugin');
      expect(button?.querySelector('code')?.textContent).toBe('Busy Plugin');
      button?.click();
      await vi.advanceTimersByTimeAsync(0);

      expect(disablePluginAndSave).toHaveBeenCalledWith('busy-plugin');
      const [disabledFragment] = castTo<[DocumentFragment]>(showNotice.mock.lastCall);
      expect(disabledFragment.textContent).toBe('Disabled Busy Plugin. Turn it back on in Settings -> Community plugins.');
      expect(disabledFragment.querySelector('code')?.textContent).toBe('Busy Plugin');
      component.unload();
    });

    it('should name the culprit but save only a profile asked for while the logs are off', async () => {
      const { client } = createHeapProfilerClient();
      const { appendedLines, component, fs, showNotice } = createHarness({ heapProfilerClient: client, settings: { shouldKeepLogs: false, shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);

      expect(await component.writeAllocationProfile('warning')).toBeNull();
      expect(fs.writeFileSync).not.toHaveBeenCalled();
      expect(appendedLines).toEqual([]);
      expect(console.warn).toHaveBeenCalledWith('Allocations by source, not saved because the logs are off', expect.anything());
      expect(showNotice).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(0);

      expect(await component.writeAllocationProfile('manual')).toMatch(/-manual\.heapprofile$/);
      expect(fs.writeFileSync).toHaveBeenCalledOnce();
      component.unload();
    });

    it('should name a plugin with no manifest by its id', async () => {
      const { client, stopSampling } = createHeapProfilerClient();
      stopSampling.mockResolvedValue({
        head: {
          callFrame: { functionName: '(root)', url: '' },
          children: [{ callFrame: { functionName: 'churn', url: 'plugin:gone-plugin' }, children: [], selfSize: BYTES_IN_MEGABYTE }],
          selfSize: 0
        }
      });
      const { component, showNotice } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);

      await component.writeAllocationProfile('warning');

      const [, options] = castTo<[DocumentFragment, PluginNoticeComponentShowNoticeOptions]>(showNotice.mock.calls[0]);
      const buttonsEl = createNoticeButtons({ buttons: options.buttons ?? [], hideNotice: noop });
      expect(buttonsEl.querySelector('button')?.textContent).toBe('Disable gone-plugin');
      component.unload();
    });

    it('should not name a plugin that allocated less than half', async () => {
      const { client, stopSampling } = createHeapProfilerClient();
      stopSampling.mockResolvedValue({
        head: {
          callFrame: { functionName: '(root)', url: '' },
          children: [
            { callFrame: { functionName: 'churn', url: 'plugin:busy-plugin' }, children: [], selfSize: BYTES_IN_MEGABYTE },
            { callFrame: { functionName: 'render', url: 'app://obsidian.md/app.js' }, children: [], selfSize: 3 * BYTES_IN_MEGABYTE }
          ],
          selfSize: 0
        }
      });
      const { component, showNotice } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);

      await component.writeAllocationProfile('warning');

      expect(showNotice).not.toHaveBeenCalled();
      component.unload();
    });

    it('should not offer the sampler hint while sampling', async () => {
      const { client } = createHeapProfilerClient();
      const { component, heap, showNotice } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);

      heap.usedBytes = 3 * GIGABYTE;
      sampleNow();

      expect(showNotice).toHaveBeenCalledWith('Heap at 75% of its limit (3.00 GB). Details in the console.');
      component.unload();
    });

    it('should log a profile it cannot write', async () => {
      const { client } = createHeapProfilerClient();
      const { component, fs } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      fs.writeFileSync.mockImplementation(() => {
        throw new Error('read-only');
      });
      component.load();
      await vi.advanceTimersByTimeAsync(0);

      expect(await component.writeAllocationProfile('manual')).toBeNull();
      expect(console.error).toHaveBeenCalledWith('Could not write the allocation profile', expect.anything());
      component.unload();
    });

    it('should write one profile at a time', async () => {
      const { client } = createHeapProfilerClient();
      const { component, fs } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);

      const [first, second] = await Promise.all([component.writeAllocationProfile('manual'), component.writeAllocationProfile('manual')]);
      expect(first).not.toBeNull();
      expect(second).toBeNull();
      expect(fs.writeFileSync).toHaveBeenCalledOnce();
      component.unload();
    });

    it('should write a profile at a warning crossing at most every 5 minutes', async () => {
      const { client } = createHeapProfilerClient();
      const { component, fs, heap, now } = createHarness({ heapProfilerClient: client, settings: { shouldSampleAllocations: true } });
      component.load();
      await vi.advanceTimersByTimeAsync(0);

      heap.usedBytes = 3 * GIGABYTE;
      sampleNow();
      await vi.advanceTimersByTimeAsync(0);
      expect(fs.writeFileSync).toHaveBeenCalledWith(expect.stringMatching(/-warning\.heapprofile$/), expect.any(String));

      heap.usedBytes = GIGABYTE;
      sampleNow();
      heap.usedBytes = 3 * GIGABYTE;
      sampleNow();
      await vi.advanceTimersByTimeAsync(0);
      expect(fs.writeFileSync).toHaveBeenCalledOnce();

      now.value += 300_000;
      heap.usedBytes = GIGABYTE;
      sampleNow();
      heap.usedBytes = 3.8 * GIGABYTE;
      sampleNow();
      await vi.advanceTimersByTimeAsync(0);
      expect(fs.writeFileSync).toHaveBeenLastCalledWith(expect.stringMatching(/-critical\.heapprofile$/), expect.any(String));
      component.unload();
    });
  });

  describe('collectGarbage', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('should say how to expose gc when it is not exposed', () => {
      const { component, showNotice } = createHarness();

      component.collectGarbage();

      expect(showNotice).toHaveBeenCalledWith('Garbage collection is not exposed. Start Obsidian with --js-flags=--expose-gc.');
    });

    it('should collect and report the heap before and after', () => {
      const { component, heap, showNotice } = createHarness();
      vi.stubGlobal('gc', () => {
        heap.usedBytes = 512 * BYTES_IN_MEGABYTE;
      });

      component.collectGarbage();

      expect(showNotice).toHaveBeenCalledWith('Garbage collected: heap 1.00 GB -> 512 MB.');
    });
  });
});
