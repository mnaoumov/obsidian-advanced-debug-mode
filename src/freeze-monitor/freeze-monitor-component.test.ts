import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type {
  App,
  Command
} from 'obsidian';
import type { Mock } from 'vitest';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { PluginSettings } from '../settings/plugin-settings.ts';
import type {
  FreezeTrailWriter,
  ObservedPerformanceEntry,
  PerformanceObserverApi
} from './freeze-monitor-component.ts';

import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { FreezeMonitorComponent } from './freeze-monitor-component.ts';
import { FreezeEntryType } from './freeze-monitor.ts';

const START_TIME = Date.UTC(2026, 11, 8, 12, 0, 0);
const PERFORMANCE_NOW = 10_000;

interface Harness {
  readonly appendedLines: string[];
  readonly commands: MockCommands;
  readonly component: FreezeMonitorComponent;
  readonly disconnect: Mock;
  readonly emit: (entries: readonly ObservedPerformanceEntry[]) => void;
  readonly executeCommandMock: Mock<(command: Command) => boolean>;
  readonly observe: Mock;
  readonly statusBarItem: HTMLElement;
}

interface HarnessOptions {
  readonly settings?: Partial<PluginSettings>;
  readonly supportedEntryTypes?: readonly string[];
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

  let callback: ((entries: readonly ObservedPerformanceEntry[]) => void) | null = null;
  const observe = vi.fn();
  const disconnect = vi.fn();
  const performanceObserverApi: PerformanceObserverApi = {
    create: (observerCallback) => {
      callback = observerCallback;
      return { disconnect, observe };
    },
    supportedEntryTypes: options.supportedEntryTypes ?? ['long-animation-frame', 'longtask']
  };

  const commands: MockCommands = { executeCommand: vi.fn<(command: Command) => boolean>(() => true) };
  const statusBarItem = createDiv();
  document.body.append(statusBarItem);
  const component = new FreezeMonitorComponent({
    addStatusBarItem: (): HTMLElement => statusBarItem,
    app: castTo<App>({ commands, plugins: { manifests: { known: { name: 'Known' } } } }),
    now: (): number => START_TIME,
    performanceNow: (): number => PERFORMANCE_NOW,
    performanceObserverApi,
    pluginSettingsComponent,
    trailWriter
  });

  return {
    appendedLines,
    commands,
    component,
    disconnect,
    emit: (entries): void => {
      callback?.(entries);
    },
    executeCommandMock: commands.executeCommand,
    observe,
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
    expect(component.getObservedEntryType()).toBeNull();
    component.unload();
  });

  it('should observe long animation frames, record a freeze over the threshold and write the trail', () => {
    const harness = createHarness();
    const { appendedLines, commands, component, disconnect, emit, observe, statusBarItem } = harness;

    component.load();
    expect(observe).toHaveBeenCalledWith({ type: 'long-animation-frame' });
    expect(component.getObservedEntryType()).toBe(FreezeEntryType.LongAnimationFrame);
    expect(statusBarItem.textContent).toBe('Freezes: 0');
    expect(statusBarItem.hasClass('advanced-debug-mode-freeze-status')).toBe(true);

    commands.executeCommand(castTo<Command>({ id: 'app:reload' }));
    expect(harness.executeCommandMock).toHaveBeenCalledOnce();

    emit([
      { blockingDuration: 50, duration: 120, scripts: [], startTime: 100 },
      { blockingDuration: 250, duration: 300, scripts: [{ duration: 300, invoker: 'i', sourceURL: 'plugin:known' }], startTime: 2000 }
    ]);

    expect(component.getHistory()).toHaveLength(1);
    expect(component.getHistory()[0]).toMatchObject({
      activity: 'command app:reload 0s ago',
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
    expect(component.getObservedEntryType()).toBeNull();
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
    expect(component.getObservedEntryType()).toBeNull();
    expect(statusBarItem.textContent).toBe('Freezes: 0');
    component.unload();
  });

  it('should not write the trail when it is off or there is no writer', () => {
    const off = createHarness({ settings: { shouldWriteFreezeTrail: false } });
    off.component.load();
    off.emit([{ duration: 400, scripts: [], startTime: 0 }]);
    expect(off.appendedLines).toEqual([]);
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
    emit([{ duration: 500, scripts: [], startTime: 0 }]);
    expect(error).toHaveBeenCalledOnce();
    expect(component.getHistory()).toHaveLength(2);
    component.unload();
  });

  it('should name a plugin by its manifest', () => {
    const { component } = createHarness();

    expect(component.getPluginName('known')).toBe('Known');
    expect(component.getPluginName('gone')).toBeNull();
  });
});
