import type { DataHandler } from '@mnaoumov/obsidian-lib/data-handler';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';

import { errorToString } from '@mnaoumov/typescript-lib/error';
import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  ensureGenericObject,
  ensureNonNullable
} from '@mnaoumov/typescript-lib/type-guards';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import { Session } from 'node:inspector/promises';
import process from 'node:process';
import { promiseHooks } from 'node:v8';
import { App } from 'obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { StackFrame } from './desktop-long-stack-traces-component.ts';
import type { HeapUsage } from './heap-capture-guard.ts';

import { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import { PluginSettings } from '../settings/plugin-settings.ts';
import {
  LongStackTracesDesktopComponent,
  MAX_CAPTURED_FRAMES_PER_STACK_FRAME,
  MAX_PARENT_STACK_FRAMES
} from './desktop-long-stack-traces-component.ts';

interface BrandedNameHolder {
  readonly brandedName?: string;
}

interface CreateComponentResult {
  readonly component: LongStackTracesDesktopComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

interface StackHolder {
  readonly stack?: unknown;
}

interface SuppressedErrorLike extends Error {
  readonly error: unknown;
  readonly suppressed: unknown;
}

type SuppressedErrorLikeConstructor = new (error: unknown, suppressed: unknown, message?: string) => SuppressedErrorLike;

interface WindowWithSuppressedError {
  readonly SuppressedError?: SuppressedErrorLikeConstructor;
}

async function collectGarbage(): Promise<void> {
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.collectGarbage');
  } finally {
    session.disconnect();
  }
}

function createComponent(settingsOverrides?: Partial<PluginSettings>): CreateComponentResult {
  const pluginSettingsComponent = createSettingsComponent(settingsOverrides);
  const app = new App();
  const component = new LongStackTracesDesktopComponent({
    app,
    nodeProcess: process,
    pluginId: 'test-plugin',
    pluginSettingsComponent,
    promiseHooks,
    readHeapUsage: (): HeapUsage => ({ heapSizeLimitInBytes: 1, usedHeapSizeInBytes: 0 })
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
  return strictProxy<PluginEventSource>({
    off: vi.fn(),
    offref: vi.fn(),
    on: vi.fn(() => castTo<ReturnType<PluginEventSource['on']>>({})),
    once: vi.fn(() => castTo<ReturnType<PluginEventSource['on']>>({}))
  });
}

function createSettingsComponent(overrides: Partial<PluginSettings> = {}): PluginSettingsComponent {
  const component = new PluginSettingsComponent({
    dataHandler: createDataHandler(),
    pluginEventSource: createPluginEventSource()
  });
  // Access the settings via the readonly getter, then apply overrides
  // we need to do this by creating a patched version
  // since defaultSettings are frozen/readonly, we'll spy on the settings getter
  const originalSettings = { ...component.defaultSettings, ...overrides };
  vi.spyOn(component, 'settings', 'get').mockReturnValue(originalSettings);
  return component;
}

function returnCallSites(_error: Error, callSites: NodeJS.CallSite[]): NodeJS.CallSite[] {
  return callSites;
}

describe('LongStackTracesComponentDesktop', () => {
  let savedError: ErrorConstructor;
  let savedPrepareStackTraceDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    savedError = window.Error;
    savedPrepareStackTraceDescriptor = Object.getOwnPropertyDescriptor(savedError, 'prepareStackTrace');
  });

  afterEach(() => {
    window.Error = savedError;
    if (savedPrepareStackTraceDescriptor) {
      Object.defineProperty(savedError, 'prepareStackTrace', savedPrepareStackTraceDescriptor);
    } else {
      Reflect.deleteProperty(savedError, 'prepareStackTrace');
    }
  });

  it('should construct without errors', () => {
    const { component } = createComponent();
    expect(component).toBeTruthy();
  });

  it('should throw when accessing OriginalError before load', () => {
    const { component } = createComponent();
    expect(() => component.OriginalError).toThrow('OriginalError is not set');
  });

  it('should not patch when shouldIncludeLongStackTraces is false', () => {
    const { component } = createComponent({ shouldIncludeLongStackTraces: false });

    component.load();

    // When disabled, OriginalError should not be set
    expect(() => component.OriginalError).toThrow('OriginalError is not set');

    component.unload();
  });

  it('should patch Error class on load when enabled', () => {
    const { component } = createComponent();
    const originalError = window.Error;

    component.load();

    expect(window.Error).not.toBe(originalError);

    component.unload();
  });

  it('should restore Error class on unload', () => {
    const { component } = createComponent();
    const originalError = window.Error;

    component.load();
    expect(window.Error).not.toBe(originalError);

    component.unload();
    expect(window.Error).toBe(originalError);
  });

  it('should set OriginalError on load', () => {
    const { component } = createComponent();
    const originalError = window.Error;

    component.load();

    expect(component.OriginalError).toBe(originalError);

    component.unload();
  });

  it('should create Error instances with modified stack traces', () => {
    const { component } = createComponent();
    component.load();

    const error = new Error('test');
    expect(error.message).toBe('test');
    expect(error.stack).toBeDefined();

    component.unload();
  });

  it('should handle Error called without new', () => {
    const { component } = createComponent();
    component.load();

    const error = new Error('test without new');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('test without new');

    component.unload();
  });

  it('should handle Error with options', () => {
    const { component } = createComponent();
    component.load();

    const cause = new Error('root cause');
    const error = new Error('wrapper', { cause });
    expect(error.message).toBe('wrapper');
    expect(error.cause).toBe(cause);

    component.unload();
  });

  it('should apply stack trace limit', () => {
    const SMALL_LIMIT = 5;
    const { component } = createComponent({ stackTraceLimit: SMALL_LIMIT });
    component.load();

    const LINE_COUNT = 20;
    const lines = Array.from({ length: LINE_COUNT }, (_, index) => `    at fn${String(index)} (file.js:${String(index)}:0)`);
    component.adjustStackLines({ executingPromise: null, lines, parentStackFrame: undefined });

    expect(lines.length).toBe(SMALL_LIMIT + 1);
    expect(lines[SMALL_LIMIT]).toContain('STACK TRACE LIMIT REACHED');

    component.unload();
  });

  it('should not apply stack trace limit when lines are within limit', () => {
    const BIG_LIMIT = 100;
    const { component } = createComponent({ stackTraceLimit: BIG_LIMIT });
    component.load();

    const LINE_COUNT = 5;
    const lines = Array.from({ length: LINE_COUNT }, (_, index) => `    at fn${String(index)} (file.js:${String(index)}:0)`);
    component.adjustStackLines({ executingPromise: null, lines, parentStackFrame: undefined });

    expect(lines.length).toBe(LINE_COUNT);

    component.unload();
  });

  it('should add stack frames with deduplication', () => {
    const { component } = createComponent();
    component.load();

    const previousLines = ['    at fnA (a.js:1:0)', '    at fnB (b.js:2:0)'];
    const newLines = ['    at fnB (b.js:2:0)', '    at fnC (c.js:3:0)'];

    component.addStackFrame({ newLines, previousLines, title: 'test frame' });

    expect(previousLines).toContain('    at fnC (c.js:3:0)');
    expect(previousLines.some((l) => l.includes('test frame'))).toBe(true);

    component.unload();
  });

  it('should not add empty stack frames', () => {
    const { component } = createComponent();
    component.load();

    const previousLines = ['    at fnA (a.js:1:0)'];
    const originalLength = previousLines.length;

    component.addStackFrame({ newLines: ['    at fnA (a.js:1:0)'], previousLines, title: 'test frame' });

    expect(previousLines.length).toBe(originalLength);

    component.unload();
  });

  it('should filter internal stack frames when disabled', () => {
    const { component } = createComponent({
      shouldIncludeInternalStackFrames: false
    });
    component.load();

    const lines = [
      '    at userFn (user.js:1:0)',
      '    at internal (node:internal/something:1:0)',
      '    at Promise. (user.js:2:0)',
      '    at new Promise (<anonymous>)',
      '    at something (plugin:test-plugin:1:0)'
    ];

    component.adjustStackLines({ executingPromise: null, lines, parentStackFrame: undefined });

    expect(lines.some((l) => l.includes('node:internal'))).toBe(false);
    expect(lines.some((l) => l.includes('plugin:test-plugin'))).toBe(false);

    component.unload();
  });

  it('should keep internal stack frames when enabled', () => {
    const { component } = createComponent({
      shouldIncludeInternalStackFrames: true
    });
    component.load();

    const lines = [
      '    at userFn (user.js:1:0)',
      '    at internal (node:internal/something:1:0)'
    ];
    const originalLength = lines.length;

    component.adjustStackLines({ executingPromise: null, lines, parentStackFrame: undefined });

    expect(lines.length).toBe(originalLength);

    component.unload();
  });

  it('should adjust stack lines with parent stack frame', () => {
    const { component } = createComponent();
    component.load();

    const parentError = new component.OriginalError('parent');
    const parentStackFrame = {
      capture: parentError,
      executingPromise: null,
      parentStackFrame: undefined,
      title: 'setTimeout'
    };

    const lines = ['    at currentFn (current.js:1:0)'];

    component.adjustStackLines({ executingPromise: null, lines, parentStackFrame });

    expect(lines.length).toBeGreaterThan(1);

    component.unload();
  });

  it('should set stack trace limit via property', () => {
    const { component } = createComponent();
    component.load();

    const NEW_LIMIT = 50;
    window.Error.stackTraceLimit = NEW_LIMIT;

    expect(component.OriginalError.stackTraceLimit).toBeGreaterThanOrEqual(NEW_LIMIT);

    component.unload();
  });

  it('should handle setting stack to custom value', () => {
    const { component } = createComponent();
    component.load();

    const error = new Error('test');
    const customStack = 'Custom stack trace';
    // eslint-disable-next-line unicorn/no-error-property-assignment -- Assigning `stack` IS the behavior under test: the patched Error must preserve a caller-set stack.
    error.stack = customStack;
    expect(error.stack).toBe(customStack);

    component.unload();
  });

  it('should pass CallSite arrays from a caller-installed Error.prepareStackTrace through new Error().stack', () => {
    const { component } = createComponent();
    component.load();

    const prepareStackTrace = vi.fn((_error: Error, callSites: NodeJS.CallSite[]) => callSites);
    window.Error.prepareStackTrace = prepareStackTrace;
    const stack: unknown = new window.Error('structured-stack probe').stack;
    expect(prepareStackTrace).toHaveBeenCalledTimes(1);
    expect(Array.isArray(stack)).toBe(true);
    expect(typeof castTo<NodeJS.CallSite[]>(stack)[0]?.getFileName).toBe('function');

    component.unload();
  });

  it('should pass CallSite arrays from a caller-installed Error.prepareStackTrace through Error.captureStackTrace()', () => {
    const { component } = createComponent();
    component.load();

    const prepareStackTrace = vi.fn((_error: Error, callSites: NodeJS.CallSite[]) => callSites);
    window.Error.prepareStackTrace = prepareStackTrace;
    const target: StackHolder = {};
    window.Error.captureStackTrace(target);
    // V8 formats a captured stack on demand, on the first read.
    const stack = target.stack;
    expect(prepareStackTrace).toHaveBeenCalledTimes(1);
    expect(Array.isArray(stack)).toBe(true);
    expect(typeof castTo<NodeJS.CallSite[]>(stack)[0]?.getFileName).toBe('function');

    component.unload();
  });

  it('should forward Error.prepareStackTrace reads and writes to the original Error class', () => {
    const { component } = createComponent();
    component.load();

    const prepareStackTrace = vi.fn((_error: Error, callSites: NodeJS.CallSite[]) => callSites);
    window.Error.prepareStackTrace = prepareStackTrace;
    expect(component.OriginalError.prepareStackTrace).toBe(prepareStackTrace);
    expect(window.Error.prepareStackTrace).toBe(prepareStackTrace);
    expect(Object.hasOwn(window.Error, 'prepareStackTrace')).toBe(false);

    Reflect.set(window.Error, 'prepareStackTrace', undefined);
    expect(component.OriginalError.prepareStackTrace).toBeUndefined();
    expect(typeof new window.Error('restored').stack).toBe('string');

    component.unload();
  });

  it('should forward an Error.prepareStackTrace delete to the original Error class', () => {
    const { component } = createComponent();
    component.load();

    window.Error.prepareStackTrace = returnCallSites;
    Reflect.deleteProperty(window.Error, 'prepareStackTrace');
    expect(Object.hasOwn(component.OriginalError, 'prepareStackTrace')).toBe(false);
    expect(window.Error.prepareStackTrace).toBeUndefined();
    expect(typeof new window.Error('deleted').stack).toBe('string');

    component.unload();
  });

  it('should forward an Error.prepareStackTrace definition to the original Error class', () => {
    const { component } = createComponent();
    component.load();

    Object.defineProperty(window.Error, 'prepareStackTrace', { configurable: true, value: returnCallSites, writable: true });
    expect(component.OriginalError.prepareStackTrace).toBe(returnCallSites);
    expect(Array.isArray(new window.Error('defined').stack)).toBe(true);

    component.unload();
  });

  it('should keep other static properties on the patched Error class', () => {
    const { component } = createComponent();
    component.load();

    Object.defineProperty(window.Error, 'customStaticProperty', { configurable: true, value: 'patched-only', writable: true });
    expect(Reflect.get(window.Error, 'customStaticProperty')).toBe('patched-only');
    expect(Object.hasOwn(component.OriginalError, 'customStaticProperty')).toBe(false);
    Reflect.deleteProperty(window.Error, 'customStaticProperty');
    expect(Object.hasOwn(window.Error, 'customStaticProperty')).toBe(false);

    component.unload();
  });

  it('should still add long stack frames when a caller-installed Error.prepareStackTrace returns a string', () => {
    const { component } = createComponent();
    component.load();

    const parentStackError = new savedError('parent');
    expect(parentStackError.stack).toBeDefined();
    component.parentStackFrame = { capture: parentStackError, executingPromise: null, parentStackFrame: undefined, title: 'parent frame' };
    window.Error.prepareStackTrace = (error: Error): string => `Formatted ${error.message}`;
    const stack = new window.Error('child').stack;
    component.parentStackFrame = undefined;
    expect(stack?.startsWith('Formatted child\n')).toBe(true);
    expect(stack).toContain('at --- parent frame ---');

    component.unload();
  });

  it('should cache computed stack', () => {
    const { component } = createComponent();
    component.load();

    const error = new Error('test');
    const stack1 = error.stack;
    const stack2 = error.stack;
    expect(stack1).toBe(stack2);

    component.unload();
  });

  it('should patch child error classes', () => {
    const { component } = createComponent();
    const OriginalTypeError = window.TypeError;

    component.load();

    const error = new TypeError('type error test');
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toBe('type error test');
    expect(error.name).toBe('TypeError');

    component.unload();

    expect(window.TypeError).toBe(OriginalTypeError);
  });

  it('should handle TypeError called without new', () => {
    const { component } = createComponent();
    component.load();

    // `TypeError('x')` without `new` is legal and must still return an error. Called through a
    // plain-function view of the constructor, because writing it literally is what the lint rules stop.
    const callWithoutNew = castTo<(message: string) => TypeError>(window.TypeError);
    const error = callWithoutNew('no new');
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toBe('no new');

    component.unload();
  });

  it('should keep AggregateError errors and message', () => {
    const { component } = createComponent();
    component.load();

    const child1 = new Error('child 1');
    const child2 = new Error('child 2');
    const error = new AggregateError([child1, child2], 'aggregate message');
    expect(error).toBeInstanceOf(AggregateError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AggregateError');
    expect(error.message).toBe('aggregate message');
    expect(error.errors).toEqual([child1, child2]);
    expect(error.stack?.startsWith('AggregateError: aggregate message\n')).toBe(true);

    component.unload();
  });

  it('should keep AggregateError options', () => {
    const { component } = createComponent();
    component.load();

    const cause = new Error('root cause');
    const error = new AggregateError([], 'aggregate message', { cause });
    expect(error.errors).toEqual([]);
    expect(error.cause).toBe(cause);

    component.unload();
  });

  it('should handle AggregateError called without new', () => {
    const { component } = createComponent();
    component.load();

    const child = new Error('child');
    const callWithoutNew = castTo<(errors: unknown[], message: string) => AggregateError>(window.AggregateError);
    const error = callWithoutNew([child], 'no new');
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.message).toBe('no new');
    expect(error.errors).toEqual([child]);

    component.unload();
  });

  it('should add long stack frames to AggregateError', () => {
    const { component } = createComponent();
    component.load();

    const parentStackError = new window.Error('parent');
    component.parentStackFrame = { capture: parentStackError, executingPromise: null, parentStackFrame: undefined, title: 'parentTitle' };
    const error = new AggregateError([], 'aggregate message');
    component.parentStackFrame = undefined;

    expect(error.stack).toContain('at --- parentTitle --- (0)');

    component.unload();
  });

  it('should keep SuppressedError error and suppressed when available', () => {
    const windowWithErrors = castTo<WindowWithSuppressedError>(window);
    if (!windowWithErrors.SuppressedError) {
      return;
    }

    const { component } = createComponent();
    component.load();

    // Read again after load: the patch replaced the class on `window`.
    const PatchedSuppressedError = ensureNonNullable(castTo<WindowWithSuppressedError>(window).SuppressedError);
    const inner = new Error('inner');
    const suppressed = new Error('suppressed');
    const error = new PatchedSuppressedError(inner, suppressed, 'suppressed message');
    expect(error).toBeInstanceOf(PatchedSuppressedError);
    expect(error.message).toBe('suppressed message');
    expect(error.error).toBe(inner);
    expect(error.suppressed).toBe(suppressed);

    component.unload();
  });

  it('should keep cause on TypeError and RangeError', () => {
    const { component } = createComponent();
    component.load();

    const cause = new Error('root cause');
    const typeError = new TypeError('type error', { cause });
    const rangeError = new RangeError('range error', { cause });
    expect(typeError.message).toBe('type error');
    expect(typeError.cause).toBe(cause);
    expect(rangeError.message).toBe('range error');
    expect(rangeError.cause).toBe(cause);

    component.unload();
  });

  it('should let errorToString print the children of an AggregateError', () => {
    const { component } = createComponent();
    component.load();

    const error = new AggregateError([new Error('first child'), new TypeError('second child')], 'aggregate message');
    const text = errorToString(error);
    expect(text).toContain('AggregateError: aggregate message');
    expect(text).toContain('first child');
    expect(text).toContain('second child');

    component.unload();
  });

  it('should handle Error called without new', () => {
    const { component } = createComponent();
    component.load();

    const callWithoutNew = castTo<(message: string) => Error>(window.Error);
    const error = callWithoutNew('no new');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('no new');

    component.unload();
  });

  it('should not throw when an ES5-style subclass calls Error and TypeError on this', () => {
    const { component } = createComponent();
    component.load();

    // `Base.call(this, message)` has `this instanceof Base` but no `new.target`. A non-null assertion on `new.target`
    // threw `Value is undefined` there, which aborted pdf.js's module evaluation in the real app.
    const callOnThis = castTo<(this: unknown, message: string) => Error>(window.Error);
    const callTypeErrorOnThis = castTo<(this: unknown, message: string) => TypeError>(window.TypeError);
    const legacyError = Object.create(window.Error.prototype as object) as Error;
    const legacyTypeError = Object.create(window.TypeError.prototype as object) as TypeError;

    const error = callOnThis.call(legacyError, 'legacy');
    const typeError = callTypeErrorOnThis.call(legacyTypeError, 'legacy type');

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBe(legacyError);
    expect(error.message).toBe('legacy');
    expect(typeError).toBeInstanceOf(TypeError);
    expect(typeError.message).toBe('legacy type');

    component.unload();
  });

  it('should keep a child error class prototype, so errors from before the patch stay instances of it', () => {
    const errorBeforePatch = new TypeError('before');
    const OriginalTypeError = window.TypeError;
    const { component } = createComponent();
    component.load();

    expect(window.TypeError).not.toBe(OriginalTypeError);
    expect(window.TypeError.prototype).toBe(OriginalTypeError.prototype);
    expect(errorBeforePatch).toBeInstanceOf(window.TypeError);
    expect(new TypeError('after')).toBeInstanceOf(OriginalTypeError);

    component.unload();
  });

  it('should let a wrapped constructor brand-check this against its own prototype', () => {
    // Shaped like core-js's `DOMException` polyfill that pdf.js installs: it throws `Incorrect invocation` unless
    // `this` inherits from its own prototype, and it keeps its `name` behind a getter-only accessor.
    const windowWithErrors = ensureGenericObject(window);
    const OriginalError = window.Error;
    function BrandCheckedError(this: unknown, message: string, name: string): Error {
      if (!Object.prototype.isPrototypeOf.call(BrandCheckedError.prototype, castTo<object>(this))) {
        throw new TypeError('Incorrect invocation');
      }

      const error = Reflect.construct(OriginalError, [message], castTo<new () => Error>(BrandCheckedError));
      Object.defineProperty(error, 'brandedName', { value: name });
      return error;
    }
    BrandCheckedError.prototype = Object.create(OriginalError.prototype as object) as Error;
    Object.defineProperty(BrandCheckedError.prototype, 'name', {
      configurable: true,
      get(this: BrandedNameHolder): string {
        return this.brandedName ?? 'BrandCheckedError';
      }
    });
    windowWithErrors['BrandCheckedError'] = BrandCheckedError;

    const { component } = createComponent();
    component.load();

    const PatchedBrandCheckedError = castTo<new (message: string, name: string) => Error>(windowWithErrors['BrandCheckedError']);
    expect(PatchedBrandCheckedError).not.toBe(BrandCheckedError);
    const error = new PatchedBrandCheckedError('Timed out', 'TimeoutError');
    expect(error).toBeInstanceOf(BrandCheckedError);
    expect(error.message).toBe('Timed out');
    expect(error.name).toBe('TimeoutError');

    component.unload();
    delete windowWithErrors['BrandCheckedError'];
  });

  it('should leave an error with no own stack, as Chromium builds a DOMException, unwrapped', () => {
    class NoOwnStackError extends Error {
      public constructor(message: string) {
        super(message);
        Reflect.deleteProperty(this, 'stack');
      }
    }
    const windowWithErrors = ensureGenericObject(window);
    windowWithErrors['NoOwnStackError'] = NoOwnStackError;

    const { component } = createComponent();
    component.load();

    const PatchedNoOwnStackError = castTo<typeof NoOwnStackError>(windowWithErrors['NoOwnStackError']);
    expect(PatchedNoOwnStackError).not.toBe(NoOwnStackError);
    const error = new PatchedNoOwnStackError('no own stack');
    expect(error.message).toBe('no own stack');
    expect(Object.getOwnPropertyDescriptor(error, 'stack')).toBeUndefined();

    component.unload();
    delete windowWithErrors['NoOwnStackError'];
  });

  it('should add long stack frames to an error whose stack is a data property', () => {
    class DataStackError extends Error {
      public constructor(message: string) {
        super(message);
        Object.defineProperty(this, 'stack', { configurable: true, value: `DataStackError: ${message}\n    at caller (file.js:1:1)`, writable: true });
      }
    }
    const windowWithErrors = ensureGenericObject(window);
    windowWithErrors['DataStackError'] = DataStackError;

    const { component } = createComponent();
    component.load();

    const PatchedDataStackError = castTo<typeof DataStackError>(windowWithErrors['DataStackError']);
    const parentStackError = new window.Error('parent');
    component.parentStackFrame = { capture: parentStackError, executingPromise: null, parentStackFrame: undefined, title: 'parentTitle' };
    const error = new PatchedDataStackError('data stack');
    component.parentStackFrame = undefined;

    expect(error.stack).toContain('DataStackError: data stack');
    expect(error.stack).toContain('at caller (file.js:1:1)');
    expect(error.stack).toContain('at --- parentTitle --- (0)');

    component.unload();
    delete windowWithErrors['DataStackError'];
  });

  it('should restore child error classes on unload', () => {
    const { component } = createComponent();
    const OriginalRangeError = window.RangeError;

    component.load();
    component.unload();

    expect(window.RangeError).toBe(OriginalRangeError);
  });

  it('should set Error.stackTraceLimit based on settings', () => {
    const LIMIT = 200;
    const { component } = createComponent({ stackTraceLimit: LIMIT });

    component.load();

    expect(window.Error.stackTraceLimit).toBe(LIMIT);

    component.unload();
  });

  it('should handle stackTraceLimit of 0', () => {
    const { component } = createComponent({ stackTraceLimit: 0 });

    component.load();

    // A setting of 0 disables the limit, so the patched class reports no limit.
    expect(window.Error.stackTraceLimit).toBe(Infinity);

    component.unload();
  });

  it('should remove consecutive stack frame titles', () => {
    const { component } = createComponent();
    component.load();

    const previousLines = ['    at fnA (a.js:1:0)'];
    const newLines = [
      '    at --- title1 --- (0)',
      '    at --- title2 --- (0)',
      '    at fnB (b.js:1:0)'
    ];

    component.addStackFrame({ newLines, previousLines, title: 'outer' });

    const nonTitleLines = previousLines.filter((l) => !l.includes('at ---'));
    expect(nonTitleLines.length).toBeGreaterThan(0);

    component.unload();
  });

  it('should wrap setTimeout callbacks with long stack traces', () => {
    const { component } = createComponent();
    component.load();

    return new Promise<void>((resolve) => {
      const callback = vi.fn(() => {
        resolve();
      });
      window.setTimeout(callback, 0);
    }).then(() => {
      component.unload();
    });
  });

  it('should wrap Promise.then callbacks', async () => {
    const { component } = createComponent();
    component.load();

    const result = await Promise.resolve('test').then((v) => `${v}-chained`);
    expect(result).toBe('test-chained');

    component.unload();
  });

  it('should wrap Promise.catch callbacks', async () => {
    const { component } = createComponent();
    component.load();

    const result = await Promise.reject(new Error('err')).catch((error: unknown) => (error as Error).message);
    expect(result).toBe('err');

    component.unload();
  });

  it('should wrap Promise.finally callbacks', async () => {
    const { component } = createComponent();
    component.load();

    let isFinallyCalled = false;
    await noopAsync().finally(() => {
      isFinallyCalled = true;
    });
    expect(isFinallyCalled).toBe(true);

    component.unload();
  });

  // Vitest's runner calls `then` on each awaited promise too, so captures are counted only over synchronous code.
  it('should capture one frame for a then call with both handlers, linked to the frame it runs under', async () => {
    const { component } = createComponent();
    component.load();

    const outerFrame = ensureNonNullable(component.captureStackFrame('outer'));
    const captureSpy = vi.spyOn(component, 'captureStackFrame');
    component.parentStackFrame = outerFrame;
    let innerFrame: StackFrame | undefined;
    // eslint-disable-next-line unicorn/prefer-then-catch -- A `then` call with both handlers is the case under test.
    const settled = noopAsync().then(() => {
      innerFrame = component.parentStackFrame;
    }, () => undefined);
    component.parentStackFrame = undefined;
    expect(captureSpy.mock.calls).toEqual([['Promise.then']]);
    await settled;

    expect(innerFrame?.title).toBe('Promise.then');
    expect(innerFrame?.parentStackFrame).toBe(outerFrame);

    component.unload();
  });

  it('should not wrap the engine callbacks Promise.all and new Promise pass, but should wrap a bound function', async () => {
    const { component } = createComponent();
    component.load();
    const captureSpy = vi.spyOn(component, 'captureStackFrame');

    const all = Promise.all([Promise.resolve(1), Promise.resolve(2)]);
    const resolvedThrough = new Promise<void>((resolve, reject) => {
      // eslint-disable-next-line unicorn/prefer-then-catch -- The engine's own resolving functions are the handlers under test.
      noopAsync().then(resolve, reject);
    });
    expect(captureSpy).not.toHaveBeenCalled();

    const bound = noopAsync().then(noop.bind(undefined));
    expect(captureSpy.mock.calls).toEqual([['Promise.then']]);

    await Promise.all([all, resolvedThrough, bound]);
    component.unload();
  });

  it('should pass the original arguments through when no handler is wrapped', async () => {
    const { component } = createComponent();
    component.load();
    const captureSpy = vi.spyOn(component, 'captureStackFrame');

    const passedThrough = Promise.resolve(7).then();
    expect(captureSpy).not.toHaveBeenCalled();
    expect(await passedThrough).toBe(7);

    component.unload();
  });

  it('should keep at most MAX_PARENT_STACK_FRAMES parent frames in a chain', () => {
    const { component } = createComponent();
    component.load();

    const frames: StackFrame[] = [];
    for (let index = 0; index <= MAX_PARENT_STACK_FRAMES + 2; index++) {
      const frame = ensureNonNullable(component.captureStackFrame(`frame ${String(index)}`));
      frames.push(frame);
      component.parentStackFrame = frame;
    }
    component.parentStackFrame = undefined;

    let chainLength = 0;
    for (let frame: StackFrame | undefined = frames.at(-1); frame; frame = frame.parentStackFrame) {
      chainLength++;
    }
    expect(chainLength).toBe(MAX_PARENT_STACK_FRAMES + 1);
    expect(frames[0]?.parentStackFrame).toBeUndefined();

    component.unload();
  });

  it('should capture a bounded number of frames and put the stack trace limit back', () => {
    const { component } = createComponent({ shouldIncludeInternalStackFrames: true });
    component.load();
    const limitBefore = component.OriginalError.stackTraceLimit;

    function recurse(depth: number): null | StackFrame {
      return depth === 0 ? component.captureStackFrame('deep') : recurse(depth - 1);
    }
    const frame = ensureNonNullable(recurse(MAX_CAPTURED_FRAMES_PER_STACK_FRAME * 3));
    const stack = frame.capture.stack as string;

    expect(stack.split('\n').slice(1)).toHaveLength(MAX_CAPTURED_FRAMES_PER_STACK_FRAME);
    expect(component.OriginalError.stackTraceLimit).toBe(limitBefore);

    component.unload();
  });

  it('should add a parent frame to an error created under it', () => {
    const { component } = createComponent();
    component.load();

    component.parentStackFrame = component.captureStackFrame('scheduled here') ?? undefined;
    const error = new Error('child');
    component.parentStackFrame = undefined;

    expect(error.stack).toContain('at --- scheduled here --- (0)');

    expect(error.stack).toContain('at --- scheduled here --- (0)');

    component.unload();
  });

  it('should add no lines for a parent frame a caller-installed Error.prepareStackTrace formats as a non-string', () => {
    const { component } = createComponent();
    component.load();

    window.Error.prepareStackTrace = returnCallSites;
    const parentStackFrame = ensureNonNullable(component.captureStackFrame('call sites'));
    const lines = ['    at currentFn (current.js:1:0)'];
    component.adjustStackLines({ executingPromise: null, lines, parentStackFrame });
    Reflect.deleteProperty(window.Error, 'prepareStackTrace');

    expect(lines).toEqual(['    at currentFn (current.js:1:0)']);

    component.unload();
  });

  it('should keep only text in a long-lived frame and in the frames it links to', () => {
    const { component } = createComponent();
    component.load();

    const grandparentFrame = ensureNonNullable(component.captureStackFrame('grandparent'));
    component.parentStackFrame = grandparentFrame;
    const parentFrame = ensureNonNullable(component.captureStackFrame('parent'));
    component.parentStackFrame = parentFrame;
    const frame = ensureNonNullable(component.captureLongLivedStackFrame('listener'));
    component.parentStackFrame = undefined;

    expect(frame.parentStackFrame).toBe(parentFrame);
    for (const { capture } of [frame, parentFrame, grandparentFrame]) {
      expect(Object.getOwnPropertyDescriptor(capture, 'stack')?.value).toContain('desktop-long-stack-traces-component.test.ts');
    }

    component.unload();
  });

  it('should keep no CallSite objects of a caller-installed Error.prepareStackTrace in a long-lived frame', () => {
    const { component } = createComponent();
    component.load();

    window.Error.prepareStackTrace = returnCallSites;
    const frame = ensureNonNullable(component.captureLongLivedStackFrame('call sites'));
    Reflect.deleteProperty(window.Error, 'prepareStackTrace');

    expect(frame.capture).toEqual({ stack: undefined });

    component.unload();
  });

  it.each([
    ['an attached event listener', (): () => void => {
      const target = new EventTarget();
      target.addEventListener('test', noop);
      return () => {
        target.dispatchEvent(new Event('test'));
      };
    }],
    ['a running interval', (): () => void => {
      const intervalId = window.setInterval(noop, 1_000_000);
      return () => {
        window.clearInterval(intervalId);
      };
    }]
  ])('should not keep the objects on the stack alive through %s', async (_label, scheduleCallback) => {
    const { component } = createComponent();
    component.load();

    class Scheduler {
      public schedule(): () => void {
        return scheduleCallback();
      }
    }

    function schedule(): [WeakRef<Scheduler>, () => void] {
      const scheduler = new Scheduler();
      return [new WeakRef(scheduler), scheduler.schedule()];
    }

    const [schedulerRef, useCallback] = schedule();
    // A `WeakRef` keeps its target until the task that made it ends.
    await new Promise((resolve) => {
      window.setTimeout(resolve, 0);
    });
    await collectGarbage();

    expect(schedulerRef.deref()).toBeUndefined();

    useCallback();
    component.unload();
  });

  it('should stop capturing while the heap is at the warning threshold, and report it once', async () => {
    let usedHeapSize = 90;
    const onHeapCaptureGuardChange = vi.fn();
    const pluginSettingsComponent = createSettingsComponent({ memoryWarningThresholdInPercent: 80 });
    const component = new LongStackTracesDesktopComponent({
      app: new App(),
      nodeProcess: process,
      onHeapCaptureGuardChange,
      pluginId: 'test-plugin',
      pluginSettingsComponent,
      promiseHooks,
      readHeapUsage: (): HeapUsage => ({ heapSizeLimitInBytes: 100, usedHeapSizeInBytes: usedHeapSize })
    });
    component.load();

    expect(component.captureStackFrame('paused')).toBeNull();
    expect(component.captureLongLivedStackFrame('paused')).toBeNull();
    const handler = vi.fn();
    await noopAsync().then(handler);
    expect(handler).toHaveBeenCalledOnce();
    expect(onHeapCaptureGuardChange).toHaveBeenCalledOnce();
    expect(onHeapCaptureGuardChange).toHaveBeenCalledWith(expect.stringContaining('long stack traces paused'));

    usedHeapSize = 10;
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(Number.MAX_SAFE_INTEGER);
    expect(component.captureStackFrame('resumed')).not.toBeNull();
    nowSpy.mockRestore();
    expect(onHeapCaptureGuardChange).toHaveBeenLastCalledWith('long stack traces resumed: the heap is at 10% of its limit');

    component.unload();
  });

  it('should wrap addEventListener and removeEventListener', () => {
    const { component } = createComponent();
    component.load();

    const listener = vi.fn();
    const target = new EventTarget();

    target.addEventListener('test', listener);
    target.dispatchEvent(new Event('test'));
    expect(listener).toHaveBeenCalledOnce();

    target.removeEventListener('test', listener);
    target.dispatchEvent(new Event('test'));
    expect(listener).toHaveBeenCalledOnce();

    component.unload();
  });

  it('should not save settings when stackTraceLimit is changed via setter', () => {
    const { component, pluginSettingsComponent } = createComponent();
    component.load();

    const editAndSaveSpy = vi.spyOn(pluginSettingsComponent, 'editAndSave').mockResolvedValue(undefined);

    const NEW_LIMIT = 42;
    window.Error.stackTraceLimit = NEW_LIMIT;

    // A runtime write is the caller's own business; only the settings tab changes the saved value.
    expect(editAndSaveSpy).not.toHaveBeenCalled();
    expect(window.Error.stackTraceLimit).toBe(NEW_LIMIT);

    component.unload();
  });

  it('should read back a temporary bump of stackTraceLimit at once, without drifting', () => {
    const LIMIT = 100;
    const BUMP = 6;
    const ROUNDS = 3;
    const { component, pluginSettingsComponent } = createComponent({ stackTraceLimit: LIMIT });
    component.load();

    const editAndSaveSpy = vi.spyOn(pluginSettingsComponent, 'editAndSave').mockResolvedValue(undefined);

    for (let round = 0; round < ROUNDS; round++) {
      window.Error.stackTraceLimit += BUMP;
      expect(window.Error.stackTraceLimit).toBe(LIMIT + BUMP);
      window.Error.stackTraceLimit -= BUMP;
    }

    expect(window.Error.stackTraceLimit).toBe(LIMIT);
    expect(pluginSettingsComponent.settings.stackTraceLimit).toBe(LIMIT);
    expect(editAndSaveSpy).not.toHaveBeenCalled();

    component.unload();
  });

  it('should restore the original Error.stackTraceLimit on unload', () => {
    const ORIGINAL_LIMIT = 17;
    const RUNTIME_LIMIT = 3;
    const previousLimit = savedError.stackTraceLimit;
    savedError.stackTraceLimit = ORIGINAL_LIMIT;
    try {
      const { component } = createComponent({ stackTraceLimit: 0 });
      component.load();

      window.Error.stackTraceLimit = RUNTIME_LIMIT;
      component.unload();

      expect(window.Error).toBe(savedError);
      expect(window.Error.stackTraceLimit).toBe(ORIGINAL_LIMIT);
    } finally {
      savedError.stackTraceLimit = previousLimit;
    }
  });

  it('should not save settings when stackTraceLimit matches current setting', () => {
    const LIMIT = 100;
    const { component, pluginSettingsComponent } = createComponent({ stackTraceLimit: LIMIT });
    component.load();

    const editAndSaveSpy = vi.spyOn(pluginSettingsComponent, 'editAndSave').mockResolvedValue(undefined);

    window.Error.stackTraceLimit = LIMIT;

    expect(editAndSaveSpy).not.toHaveBeenCalled();

    component.unload();
  });

  it('should handle child error class whose base class is not yet patched', () => {
    const { component } = createComponent();

    // Create a custom error class that extends from a non-standard base
    class CustomBase extends Error {}
    class CustomChild extends CustomBase {}

    const windowWithErrors = ensureGenericObject(window);
    windowWithErrors['CustomChild'] = CustomChild;

    component.load();

    // CustomChild's base (CustomBase) is not in the originalPrototypeToPatchedClassMap
    // because CustomBase itself is not a direct child of Error — it IS a child of Error
    // but the iteration processes children of Error. CustomBase will be patched first,
    // then CustomChild's base prototype resolves to PatchedCustomBase.
    // This exercises the patchErrorClasses iteration.
    expect(window.Error).not.toBe(savedError);

    component.unload();

    delete windowWithErrors['CustomChild'];
  });

  it('should wrap setTimeout with string handler', () => {
    const { component } = createComponent();
    component.load();

    return new Promise<void>((resolve) => {
      window.setTimeout(castTo<() => void>('void 0'), 0);
      window.setTimeout(() => {
        resolve();
      }, 0);
    }).then(() => {
      component.unload();
    });
  });

  it('should use Infinity for stackTraceLimit when setting value is 0', () => {
    const { component } = createComponent({ stackTraceLimit: 0 });
    component.load();

    // When stackTraceLimit is 0 (falsy), the code uses Infinity
    // This is set in patchBaseErrorClass: window.Error.stackTraceLimit = settings.stackTraceLimit || Infinity
    expect(component.OriginalError.stackTraceLimit).toBe(Infinity);

    component.unload();
  });
});
