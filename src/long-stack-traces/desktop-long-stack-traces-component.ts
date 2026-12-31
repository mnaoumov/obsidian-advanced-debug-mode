import type { ConditionalKeys } from 'type-fest';

import { AllWindowsEventComponent } from '@mnaoumov/obsidian-lib/components/all-windows-event-component';
import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { filterInPlace } from '@mnaoumov/typescript-lib/array';
import { getDebugger } from '@mnaoumov/typescript-lib/debug';
import {
  assignWithNonEnumerableProperties,
  castTo
} from '@mnaoumov/typescript-lib/object-utils';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { ValueWrapper } from '@mnaoumov/typescript-lib/value-wrapper';
import { App } from 'obsidian';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type { PromiseHooks } from './desktop-async-long-stack-traces-component.ts';
import type { HeapUsage } from './heap-capture-guard.ts';
import type { GenericFunctionWithOriginalFunction } from './types.ts';

import { AddLongStackTracesPatchComponent } from './add-long-stack-traces-patch-component.ts';
import { AsyncLongStackTracesComponent } from './desktop-async-long-stack-traces-component.ts';
import { EventTargetPatchComponent } from './event-target-patch-component.ts';
import {
  formatHeapCaptureGuardChange,
  HeapCaptureGuard
} from './heap-capture-guard.ts';

const PREPARE_STACK_TRACE_PROPERTY_NAME = 'prepareStackTrace';

const LONG_STACK_TRACES_DEBUG_NAMESPACE = 'advanced-debug-mode:long-stack-traces';

/**
 * How many parent frames a chain keeps. A callback scheduled from inside another wrapped callback links to that
 * callback's frame, so a loop that schedules its next step from the current one (a vault walk, a polling timer) grew
 * the chain by one frame per step, and every frame held a captured stack trace: one vault held 51,300 of them after a
 * full GC. Older frames are cut off, so a chain retains at most this many captures.
 */
export const MAX_PARENT_STACK_FRAMES = 20;

/**
 * How many frames of the code that schedules a callback are captured, before the internal frames that are filtered
 * out. V8 sizes a capture by `Error.stackTraceLimit`, not by the real depth of the stack: measured in Node.js 24, a
 * capture five frames deep cost 495 bytes at a limit of 10 and 3,092 bytes at 110, the limit the default setting
 * gives. The frames nearest the scheduling call say where it was made, and the parent frames carry the rest.
 */
export const MAX_CAPTURED_FRAMES_PER_STACK_FRAME = 10;

/**
 * A plain object `Error.captureStackTrace` was called on. V8 keeps the structured trace and formats the `stack`
 * string only when it is first read, so a frame that is never printed is never formatted.
 */
export interface StackCapture {
  readonly stack?: unknown;
}

export interface StackFrame {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Replaced by its formatted text once a long-lived callback runs under the frame.
  capture: StackCapture;
  readonly executingPromise: null | Promise<unknown>;
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Cut by a later capture once the chain is MAX_PARENT_STACK_FRAMES long.
  parentStackFrame: StackFrame | undefined;
  readonly title: string;
}

type GenericConstructor = new (...$arguments: unknown[]) => unknown;

interface LongStackTracesDesktopComponentAddStackFrameParams {
  readonly newLines: string[];
  readonly previousLines: string[];
  readonly title: string;
}

interface LongStackTracesDesktopComponentAdjustStackLinesParams {
  readonly executingPromise: null | Promise<unknown>;
  readonly lines: string[];
  readonly parentStackFrame: StackFrame | undefined;
}

interface LongStackTracesDesktopComponentConstructorParams {
  readonly app: App;
  readonly nodeProcess: NodeJS.Process;
  readonly onHeapCaptureGuardChange?: ((this: void, message: string) => void) | undefined;
  readonly pluginId: string;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  readonly promiseHooks: PromiseHooks;
  readonly readHeapUsage: (this: void) => HeapUsage;
}

type LongStackTracesDesktopComponentPatchWithLongStackTracesParams<$Object extends object> = PatchParams<$Object>;

interface PatchParams<$Object extends object> {
  readonly $object: $Object;
  readonly handlerArgumentIndex: number | number[];
  readonly isLongLived?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- Need Function generics.
  readonly methodName: ConditionalKeys<$Object, Function>;
  readonly shouldConvertStringToFunction?: boolean;
  readonly stackFrameTitle: string;
}

type WindowWithErrorConstructors = Record<string, GenericConstructor> & typeof window;

export class LongStackTracesDesktopComponent extends ComponentEx {
  public parentStackFrame: StackFrame | undefined;

  public get OriginalError(): ErrorConstructor {
    if (!this._OriginalError) {
      throw new Error('OriginalError is not set');
    }
    return this._OriginalError;
  }

  private _OriginalError?: ErrorConstructor;
  private readonly app: App;

  private asyncLongStackTracesComponent?: AsyncLongStackTracesComponent;

  private readonly heapCaptureGuard: HeapCaptureGuard;

  private internalStackFrameLocations: string[] = [];

  private readonly nodeProcess: NodeJS.Process;

  private readonly pluginId: string;

  private readonly pluginSettingsComponent: PluginSettingsComponent;

  private readonly promiseHooks: PromiseHooks;

  // The value `Error.stackTraceLimit` reads while the patch is on. Code that bumps the limit for a moment and puts it
  // back (`Error.stackTraceLimit += k; ...; Error.stackTraceLimit -= k`) must read its own write straight away, so this
  // lives in memory and never goes to the settings. Only the settings tab changes the saved value.
  private stackTraceLimit = Infinity;

  public constructor(params: LongStackTracesDesktopComponentConstructorParams) {
    super();
    this.app = params.app;
    this.nodeProcess = params.nodeProcess;
    this.pluginId = params.pluginId;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.promiseHooks = params.promiseHooks;
    this.heapCaptureGuard = new HeapCaptureGuard({
      getThresholdInPercent: (): number => this.pluginSettingsComponent.settings.memoryWarningThresholdInPercent,
      getTime: (): number => performance.now(),
      onChange: (change): void => {
        const message = formatHeapCaptureGuardChange(change);
        getDebugger(LONG_STACK_TRACES_DEBUG_NAMESPACE)(message);
        params.onHeapCaptureGuardChange?.(message);
      },
      readHeapUsage: params.readHeapUsage
    });
  }

  public addStackFrame(params: LongStackTracesDesktopComponentAddStackFrameParams): void {
    const { previousLines, title } = params;
    const previousLinesSet = new Set(previousLines);
    const newLines = [...params.newLines];
    this.filterInternalStackFrames(newLines);

    const STACK_FRAME_TITLE_PREFIX = 'at ---';
    filterInPlace(newLines, (line) => line.includes(STACK_FRAME_TITLE_PREFIX) || !previousLinesSet.has(line));
    filterInPlace(newLines, (line, index) => !line.includes(STACK_FRAME_TITLE_PREFIX) || newLines[index + 1]?.includes(STACK_FRAME_TITLE_PREFIX) === false);

    if (newLines.length > 0) {
      previousLines.push(generateStackTraceLine(title), ...newLines);
    }
  }

  public adjustStackLines(params: LongStackTracesDesktopComponentAdjustStackLinesParams): void {
    const { executingPromise, lines, parentStackFrame } = params;
    this.filterInternalStackFrames(lines);

    if (parentStackFrame) {
      this.addStackFrame({
        newLines: this.getStackFrameLines(parentStackFrame),
        previousLines: lines,
        title: parentStackFrame.title
      });
    }

    this.applyStackTraceLimit(lines);
    this.asyncLongStackTracesComponent?.adjustStackLines(lines, executingPromise);
  }

  /**
   * Captures the frame of a callback that stays registered, such as an event listener or an interval, or returns
   * `null` while the heap guard has paused capturing.
   *
   * A capture references the function and the receiver of every call on the stack until it is formatted. A callback that
   * runs once lets go of them soon, but a listener kept them for as long as it was attached: a listener added while a
   * plugin's patch was on the stack kept that plugin's instance, with all its caches, after the plugin was updated or
   * disabled. So the frame and its parents are formatted at once, and only their text is kept.
   *
   * @param title - The frame's title, such as `addEventListener`.
   * @returns The frame, linked to the frame the current code runs under.
   */
  public captureLongLivedStackFrame(title: string): null | StackFrame {
    const stackFrame = this.captureStackFrame(title);
    for (let current: null | StackFrame | undefined = stackFrame; current; current = current.parentStackFrame) {
      const { stack } = current.capture;
      // A caller-installed `Error.prepareStackTrace` may return `CallSite` objects, which hold the same references.
      current.capture = { stack: typeof stack === 'string' ? stack : undefined };
    }
    return stackFrame;
  }

  /**
   * Captures the frame a callback scheduled now will run under, or returns `null` while the heap guard has
   * paused capturing.
   *
   * @param title - The frame's title, such as `Promise.then`.
   * @returns The frame, linked to the frame the current code runs under.
   */
  public captureStackFrame(title: string): null | StackFrame {
    if (this.heapCaptureGuard.isSuspended()) {
      return null;
    }

    const capture: StackCapture = {};
    const OriginalError = this.OriginalError;
    const stackTraceLimit = OriginalError.stackTraceLimit;
    OriginalError.stackTraceLimit = Math.min(this.stackTraceLimit, MAX_CAPTURED_FRAMES_PER_STACK_FRAME) + this.getAdditionalStackFramesCount();
    try {
      OriginalError.captureStackTrace(capture);
    } finally {
      OriginalError.stackTraceLimit = stackTraceLimit;
    }

    const parentStackFrame = this.parentStackFrame;
    let ancestor = parentStackFrame;
    for (let depth = 1; depth < MAX_PARENT_STACK_FRAMES && ancestor; depth++) {
      ancestor = ancestor.parentStackFrame;
    }
    if (ancestor) {
      ancestor.parentStackFrame = undefined;
    }

    return {
      capture,
      executingPromise: this.getExecutingPromise(),
      parentStackFrame,
      title
    };
  }

  public override onload(): void {
    if (!this.isEnabled()) {
      return;
    }

    type WindowEx = typeof window & Window;

    this.internalStackFrameLocations = [
      `plugin:${this.pluginId}`,
      'node:internal',
      'at Promise.',
      'at new Promise'
    ];

    // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- The patch replaces the main window's Error, so the original is read from that same window.
    this._OriginalError = window.Error;
    this.patchErrorClasses();

    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- Need Function generics.
    const methodNames: ConditionalKeys<WindowEx, Function>[] = [
      'setTimeout',
      'setInterval',
      'queueMicrotask',
      'requestAnimationFrame'
    ];

    const methodNamesWithPossibleStringHandlers = new Set([
      'setInterval',
      'setTimeout'
    ]);

    this.addChild(new AllWindowsEventComponent(this.app)).registerAllWindowsHandler((win) => {
      for (const methodName of methodNames) {
        this.patchWithLongStackTraces({
          $object: win as WindowEx,
          handlerArgumentIndex: 0,
          isLongLived: methodName === 'setInterval',
          methodName,
          shouldConvertStringToFunction: methodNamesWithPossibleStringHandlers.has(methodName),
          stackFrameTitle: methodName
        });
      }
    });

    this.addChild(new EventTargetPatchComponent(this));

    this.patchWithLongStackTraces({
      $object: Promise.prototype,
      handlerArgumentIndex: [0, 1],
      methodName: 'then',
      stackFrameTitle: 'Promise.then'
    });

    this.patchWithLongStackTraces({
      $object: Promise.prototype,
      handlerArgumentIndex: 0,
      methodName: 'catch',
      stackFrameTitle: 'Promise.catch'
    });

    this.patchWithLongStackTraces({
      $object: Promise.prototype,
      handlerArgumentIndex: 0,
      methodName: 'finally',
      stackFrameTitle: 'Promise.finally'
    });

    this.addChild(new AllWindowsEventComponent(this.app)).registerAllWindowsHandler((win) => {
      this.patchWithLongStackTraces({
        $object: win as WindowEx,
        handlerArgumentIndex: 0,
        methodName: 'setImmediate',
        stackFrameTitle: 'setImmediate'
      });
    });

    this.patchWithLongStackTraces({
      $object: this.nodeProcess,
      handlerArgumentIndex: 0,
      methodName: 'nextTick',
      stackFrameTitle: 'process.nextTick'
    });

    this.asyncLongStackTracesComponent = new AsyncLongStackTracesComponent({
      longStackTracesComponent: this,
      pluginSettingsComponent: this.pluginSettingsComponent,
      promiseHooks: this.promiseHooks
    });
    this.addChild(this.asyncLongStackTracesComponent);
  }

  private applyStackTraceLimit(lines: string[]): void {
    if (!(lines.length > this.stackTraceLimit)) {
      return;
    }

    lines.splice(this.stackTraceLimit);
    lines.push(generateStackTraceLine('STACK TRACE LIMIT REACHED'));
  }

  private filterInternalStackFrames(lines: string[]): void {
    if (!this.pluginSettingsComponent.settings.shouldIncludeInternalStackFrames) {
      filterInPlace(lines, (line) => !!line && this.internalStackFrameLocations.every((location) => !line.includes(location)));
    }
  }

  private getAdditionalStackFramesCount(): number {
    const MAX_ADDITIONAL_INTERNAL_STACK_FRAMES_COUNT = 10;
    return this.pluginSettingsComponent.settings.shouldIncludeInternalStackFrames ? 0 : MAX_ADDITIONAL_INTERNAL_STACK_FRAMES_COUNT;
  }

  private getChildErrorClassNames(): string[] {
    const errorClassNames: string[] = [];
    const windowWithErrorConstructors = window as WindowWithErrorConstructors;
    for (const key of Object.getOwnPropertyNames(windowWithErrorConstructors)) {
      const value = windowWithErrorConstructors[key];
      if (typeof value === 'function' && Object.prototype.isPrototypeOf.call(this.OriginalError.prototype, value.prototype)) {
        errorClassNames.push(key);
      }
    }

    return errorClassNames;
  }

  private getExecutingPromise(): null | Promise<unknown> {
    return this.asyncLongStackTracesComponent?.getExecutingPromise() ?? null;
  }

  /**
   * The lines a frame stands for: its own captured trace, then its parent chain and async frames, exactly as the
   * `stack` of an error created where the frame was captured would read.
   *
   * @param stackFrame - The frame.
   * @returns The lines, without the header line.
   */
  private getStackFrameLines(stackFrame: StackFrame): string[] {
    const stack = stackFrame.capture.stack;
    // A caller-installed `Error.prepareStackTrace` may format the capture as something other than a string.
    const lines = typeof stack === 'string' ? stack.split('\n').slice(1) : [];
    this.adjustStackLines({ executingPromise: stackFrame.executingPromise, lines, parentStackFrame: stackFrame.parentStackFrame });
    return lines;
  }

  private getStackTraceLimit(): number {
    return this.stackTraceLimit;
  }

  private isEnabled(): boolean {
    return this.pluginSettingsComponent.settings.shouldIncludeLongStackTraces;
  }

  private patchBaseErrorClass(): void {
    const thisWrapper = ValueWrapper.of(this);
    // eslint-disable-next-line unicorn/prefer-options-parameter -- Stands in for the native Error constructor, so it keeps Error's positional signature.
    function PatchedError(message?: string, errorOptions?: ErrorOptions): Error {
      // Decided by `new.target`, not by `this instanceof`: an ES5-style subclass runs `Error.call(this, message)`, where
      // `this` IS an error but there is no `new.target` to construct with. The native class returns a fresh error then.
      const newTarget = castTo<GenericConstructor | undefined>(new.target);
      if (newTarget === undefined) {
        // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Constructs through the patched main-window Error, the class this function replaces.
        return new window.Error(message, errorOptions);
      }

      const error = Reflect.construct(thisWrapper.value.OriginalError, [message, errorOptions], newTarget);
      error.name = 'Error';
      thisWrapper.value.wrapErrorStack(error);
      return error;
    }

    PatchedError.prototype = this.OriginalError.prototype;
    Object.setPrototypeOf(PatchedError, this.OriginalError);
    assignWithNonEnumerableProperties(PatchedError, this.OriginalError);

    // V8 consults `prepareStackTrace` on the realm's original `Error` only, so a formatter assigned to the patched class
    // must land there, or `new Error().stack` and `Error.captureStackTrace()` never call it. The proxy routes reads,
    // writes, redefinitions and deletes of that one property to the original class.
    Reflect.deleteProperty(PatchedError, PREPARE_STACK_TRACE_PROPERTY_NAME);
    const OriginalError = this.OriginalError;
    const PatchedErrorProxy = new Proxy(PatchedError, {
      defineProperty(target, property, attributes): boolean {
        return Reflect.defineProperty(property === PREPARE_STACK_TRACE_PROPERTY_NAME ? OriginalError : target, property, attributes);
      },
      deleteProperty(target, property): boolean {
        return Reflect.deleteProperty(property === PREPARE_STACK_TRACE_PROPERTY_NAME ? OriginalError : target, property);
      },
      get(target, property, receiver): unknown {
        return property === PREPARE_STACK_TRACE_PROPERTY_NAME ? Reflect.get(OriginalError, property) : Reflect.get(target, property, receiver);
      },
      set(target, property, value, receiver): boolean {
        return property === PREPARE_STACK_TRACE_PROPERTY_NAME
          ? Reflect.set(OriginalError, property, value)
          : Reflect.set(target, property, value, receiver);
      }
    });

    Object.defineProperty(PatchedError, 'stackTraceLimit', {
      configurable: true,
      enumerable: true,
      get: thisWrapper.value.getStackTraceLimit.bind(thisWrapper.value),
      set: thisWrapper.value.setStackTraceLimit.bind(thisWrapper.value)
    });

    const originalStackTraceLimit = this.OriginalError.stackTraceLimit;
    // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Long stack traces patch the main window's Error, the realm the plugin code runs in, at its standard name.
    window.Error = PatchedErrorProxy as ErrorConstructor;
    // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Same main-window Error as the line above.
    window.Error.stackTraceLimit = this.pluginSettingsComponent.settings.stackTraceLimit || Infinity;

    this.register(() => {
      // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Restores the main window's Error that load patched, at its standard name.
      window.Error = this.OriginalError;
      // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Same main-window Error as the line above.
      window.Error.stackTraceLimit = originalStackTraceLimit;
    });
  }

  private patchErrorClasses(): void {
    this.patchBaseErrorClass();
    const thisWrapper = ValueWrapper.of(this);

    // Explicitly typed: the map holds every patched Error class, whose shapes differ, so seeding it
    // in the constructor must not narrow the value type to the base class alone.
    // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- The patched base class lives on the main window, where patchBaseErrorClass put it.
    const originalPrototypeToPatchedClassMap = new Map<unknown, unknown>([[this.OriginalError.prototype, window.Error]]);

    const windowWithErrorConstructors = window as WindowWithErrorConstructors;
    const childErrorClassNames = this.getChildErrorClassNames();

    for (const childErrorClassName of childErrorClassNames) {
      const OriginalChildError = ensureNonNullable(windowWithErrorConstructors[childErrorClassName]);

      const baseClassPrototype = Object.getPrototypeOf(OriginalChildError.prototype as object);
      const PatchedBaseError = originalPrototypeToPatchedClassMap.get(baseClassPrototype) as GenericConstructor | undefined;
      if (!PatchedBaseError) {
        continue;
      }

      function PatchedChildError(...$arguments: unknown[]): unknown {
        // See `PatchedError`: a call without `new`, including an ES5 subclass's `Base.call(this)`, gets a fresh error.
        const newTarget = castTo<GenericConstructor | undefined>(new.target);
        if (newTarget === undefined) {
          const PatchedChildErrorWrapper = ensureNonNullable(windowWithErrorConstructors[childErrorClassName]);
          return new (castTo<GenericConstructor>(PatchedChildErrorWrapper))(...$arguments);
        }

        // The ORIGINAL child constructor builds the error, so each class keeps its own argument handling:
        // `AggregateError(errors, message, options)` sets `errors`, `SuppressedError(error, suppressed, message)` sets
        // `error` and `suppressed`. Passing the arguments to the patched base `Error` instead stringified `errors` into
        // `message` and left `errors` undefined. Its `name` comes from the shared prototype below, so it is not
        // assigned: `DOMException`'s `name` is the second argument behind a getter-only accessor, and an assignment
        // either throws or overwrites `AbortError` with `DOMException`.
        const error = Reflect.construct(OriginalChildError, $arguments, newTarget) as Error;
        thisWrapper.value.wrapErrorStack(error);
        return error;
      }

      // The ORIGINAL prototype, not a copy, exactly as `PatchedError` shares `Error.prototype`. A constructor that
      // brand-checks `this` sees the instance it expects: pdf.js bundles core-js's `DOMException` polyfill, which may
      // replace `window.DOMException` before this patch wraps it, and throws `Incorrect invocation` on any `this` not
      // inheriting from the native `DOMException.prototype`. Errors built before the patch stay `instanceof` it, too.
      PatchedChildError.prototype = OriginalChildError.prototype as object;
      Object.setPrototypeOf(PatchedChildError, OriginalChildError);

      originalPrototypeToPatchedClassMap.set(OriginalChildError.prototype, PatchedChildError);

      windowWithErrorConstructors[childErrorClassName] = assignWithNonEnumerableProperties(PatchedChildError, OriginalChildError);

      this.register(() => {
        windowWithErrorConstructors[childErrorClassName] = OriginalChildError;
      });
    }
  }

  private patchWithLongStackTraces<$Object extends object>(params: LongStackTracesDesktopComponentPatchWithLongStackTracesParams<$Object>): void {
    const generic$Object = params.$object as Record<string, GenericFunctionWithOriginalFunction>;

    this.addChild(
      new AddLongStackTracesPatchComponent({
        $object: generic$Object,
        handlerArgumentIndex: params.handlerArgumentIndex,
        isLongLived: params.isLongLived ?? false,
        longStackTracesDesktopComponent: this,
        methodName: castTo<string>(params.methodName),
        shouldConvertStringToFunction: params.shouldConvertStringToFunction,
        stackFrameTitle: params.stackFrameTitle
      })
    );
  }

  private setStackTraceLimit(value: number): void {
    this.stackTraceLimit = value;
    this.OriginalError.stackTraceLimit = value + this.getAdditionalStackFramesCount();
  }

  private wrapErrorStack(error: Error): void {
    const parentStackFrame = this.parentStackFrame;
    const executingPromise = this.getExecutingPromise();

    let cachedStack: unknown;

    // A host error class may keep `stack` off the instance: Chromium's native `DOMException` has no own `stack`, and
    // pdf.js's core-js probe `"stack" in new DOMException(1, 2)` runs while it loads. Asserting the descriptor threw
    // `Value is undefined` there and aborted pdf.js, so such an error is left as it is.
    const originalStackPropertyDescriptor = Object.getOwnPropertyDescriptor(error, 'stack');
    if (!originalStackPropertyDescriptor) {
      return;
    }

    const adjustStackLines = this.adjustStackLines.bind(this);
    Object.defineProperty(error, 'stack', {
      configurable: true,
      enumerable: false,
      get() {
        if (cachedStack !== undefined) {
          return cachedStack;
        }

        // A data property, as core-js's `DOMException` polyfill defines it, holds the formatted stack as its value.
        const originalStack: unknown = originalStackPropertyDescriptor.get ? originalStackPropertyDescriptor.get.call(error) : originalStackPropertyDescriptor.value;
        if (typeof originalStack !== 'string') {
          // A caller-installed `Error.prepareStackTrace` returned a non-string (e.g. the `CallSite` array `depd` asks for).
          // Long stack traces only add frames to a formatted string, so the formatter's result is returned as is.
          cachedStack = originalStack;
          return cachedStack;
        }

        const lines = originalStack.split('\n');
        adjustStackLines({ executingPromise, lines, parentStackFrame });
        cachedStack = lines.join('\n');
        return cachedStack;
      },
      set(value: unknown) {
        originalStackPropertyDescriptor.set?.call(error, value);
        cachedStack = value;
      }
    });
  }
}

function generateStackTraceLine(title: string): string {
  return `    at --- ${title} --- (0)`;
}
