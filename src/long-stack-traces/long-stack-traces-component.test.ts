import type { DataHandler } from '@mnaoumov/obsidian-lib/data-handler';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';

import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import process from 'node:process';
import { promiseHooks } from 'node:v8';
import {
  App,
  Component,
  Platform
} from 'obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { LongStackTracesDesktopComponent } from './desktop-long-stack-traces-component.ts';

import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { LongStackTracesComponent } from './long-stack-traces-component.ts';

const MockLongStackTracesDesktopComponent = vi.fn();

vi.mock('./desktop-long-stack-traces-component.ts', () => ({
  LongStackTracesDesktopComponent: MockLongStackTracesDesktopComponent
}));

interface CreateComponentResult {
  readonly component: LongStackTracesComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

type EventCallback = (...$arguments: unknown[]) => unknown;

function captureEventCallbacks(pluginSettingsComponent: PluginSettingsComponent): Map<string, EventCallback[]> {
  const captured = new Map<string, EventCallback[]>();

  const originalOn = (pluginSettingsComponent.on as (...$arguments: unknown[]) => unknown).bind(pluginSettingsComponent);

  (vi.spyOn(pluginSettingsComponent, 'on') as ReturnType<typeof vi.fn>).mockImplementation((name: string, callback: EventCallback, context?: unknown) => {
    let callbacks = captured.get(name);
    if (!callbacks) {
      callbacks = [];
      captured.set(name, callbacks);
    }
    callbacks.push(callback);
    return originalOn(name, callback, context);
  });

  return captured;
}

function createComponent(): CreateComponentResult {
  const pluginSettingsComponent = new PluginSettingsComponent({
    dataHandler: createDataHandler(),
    pluginEventSource: createPluginEventSource()
  });
  const app = new App();
  const component = new LongStackTracesComponent({
    app,
    pluginId: 'test-plugin',
    pluginSettingsComponent
  });
  return { component, pluginSettingsComponent };
}

function createDataHandler(): DataHandler {
  return {
    loadData: vi.fn().mockResolvedValue(null),
    saveData: vi.fn().mockResolvedValue(undefined)
  };
}

function createPluginEventSource(): PluginEventSource {
  return strictProxy<PluginEventSource>({});
}

describe('LongStackTracesComponent', () => {
  let isSavedIsDesktop: boolean;

  beforeEach(() => {
    isSavedIsDesktop = Platform.isDesktop;
    MockLongStackTracesDesktopComponent.mockClear();
    MockLongStackTracesDesktopComponent.mockImplementation(mockComponent);

    function mockComponent(): Component {
      return new Component();
    }
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isSavedIsDesktop });
    vi.restoreAllMocks();
  });

  it('should construct without errors', () => {
    const { component } = createComponent();

    expect(component).toBeInstanceOf(Component);
  });

  it('should dynamically import and add desktop child when Platform.isDesktop is true', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: true });
    const { component } = createComponent();

    await component.onloadAsync();

    expect(MockLongStackTracesDesktopComponent).toHaveBeenCalledOnce();
    expect(MockLongStackTracesDesktopComponent).toHaveBeenCalledWith(expect.objectContaining({
      nodeProcess: process,
      promiseHooks
    }));
    const [params] = MockLongStackTracesDesktopComponent.mock.calls[0] as ConstructorParameters<typeof LongStackTracesDesktopComponent>;
    expect(params.readHeapUsage()).toEqual({ heapSizeLimitInBytes: expect.any(Number) as number, usedHeapSizeInBytes: expect.any(Number) as number });

    component.unload();
  });

  it('should skip desktop component when Platform.isDesktop is false', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    const { component } = createComponent();

    await component.onloadAsync();

    expect(MockLongStackTracesDesktopComponent.mock.calls).toHaveLength(0);

    component.unload();
  });

  it('should reload when loadSettings event fires with non-initial load', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    const { component, pluginSettingsComponent } = createComponent();
    const captured = captureEventCallbacks(pluginSettingsComponent);

    await component.onloadAsync();

    const loadSettingsCallbacks = captured.get('loadSettings');
    expect(loadSettingsCallbacks).toBeDefined();

    const unloadSpy = vi.spyOn(component, 'unload');
    const loadWithPromisesSpy = vi.spyOn(component, 'loadWithPromises').mockResolvedValue(undefined);

    for (const callback of loadSettingsCallbacks ?? []) {
      await callback({}, false);
    }

    expect(unloadSpy).toHaveBeenCalledOnce();
    expect(loadWithPromisesSpy).toHaveBeenCalledOnce();

    component.unload();
  });

  it('should not reload when loadSettings event fires with initial load', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    const { component, pluginSettingsComponent } = createComponent();
    const captured = captureEventCallbacks(pluginSettingsComponent);

    await component.onloadAsync();

    const unloadSpy = vi.spyOn(component, 'unload');
    const loadSettingsCallbacks = captured.get('loadSettings');
    expect(loadSettingsCallbacks).toBeDefined();

    for (const callback of loadSettingsCallbacks ?? []) {
      await callback({}, true);
    }

    expect(unloadSpy).not.toHaveBeenCalled();

    component.unload();
  });

  it('should reload when saveSettings event fires', async () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    const { component, pluginSettingsComponent } = createComponent();
    const captured = captureEventCallbacks(pluginSettingsComponent);

    await component.onloadAsync();

    const unloadSpy = vi.spyOn(component, 'unload');
    const loadWithPromisesSpy = vi.spyOn(component, 'loadWithPromises').mockResolvedValue(undefined);

    const saveSettingsCallbacks = captured.get('saveSettings');
    expect(saveSettingsCallbacks).toBeDefined();

    for (const callback of saveSettingsCallbacks ?? []) {
      await callback({}, {}, undefined);
    }

    expect(unloadSpy).toHaveBeenCalledOnce();
    expect(loadWithPromisesSpy).toHaveBeenCalledOnce();

    component.unload();
  });
});
