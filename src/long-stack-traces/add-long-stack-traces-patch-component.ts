import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';
import { createFunction } from '@mnaoumov/typescript-lib/function';

import type {
  LongStackTracesDesktopComponent,
  StackFrame
} from './desktop-long-stack-traces-component.ts';
import type {
  GenericFunctionWithOriginalFunction,
  GenericFunctionWithOriginalFunctionObject
} from './types.ts';

import { isEventListenerObject } from './event-listener.ts';

export type AfterPatchFunction = (this: void, params: AfterPatchParams) => void;

export interface AfterPatchParams {
  // eslint-disable-next-line unicorn/name-replacements -- The rule's replacement `function` is a reserved word and cannot be a binding name.
  readonly fn: GenericFunctionWithOriginalFunction;
  readonly originalArguments: unknown[];
  readonly originalThis: unknown;
  readonly wrappedFunction: GenericFunctionWithOriginalFunction;
}

interface AddLongStackTracesPatchComponentConstructorParams {
  readonly $object: GenericFunctionWithOriginalFunctionObject;
  readonly afterPatch: AfterPatchFunction | undefined;
  readonly handlerArgumentIndex: number | number[];
  readonly longStackTracesDesktopComponent: LongStackTracesDesktopComponent;
  readonly methodName: string;
  readonly shouldConvertStringToFunction: boolean | undefined;
  readonly stackFrameTitle: string;
}

interface AddLongStackTracesPatchComponentPatchWithLongStackTracesParams {
  readonly originalArguments: unknown[];
  readonly originalMethodBound: GenericFunctionWithOriginalFunction;
  readonly originalThis: unknown;
}

interface AddLongStackTracesPatchComponentWrapWithStackTracesParams extends AddLongStackTracesPatchComponentPatchWithLongStackTracesParams {
  // eslint-disable-next-line unicorn/name-replacements -- The rule's replacement `function` is a reserved word and cannot be a binding name.
  readonly fn: GenericFunctionWithOriginalFunction;
  readonly stackFrame: StackFrame;
}

const BOUND_FUNCTION_NAME_PREFIX = 'bound ';
const NATIVE_CODE_SUFFIX = '{ [native code] }';
// Read once, so a later replacement of `Function.prototype.toString` cannot change what the check sees.
// eslint-disable-next-line @typescript-eslint/unbound-method -- Called with an explicit `this` through `call`.
const functionToString = Function.prototype.toString;

export class AddLongStackTracesPatchComponent extends MonkeyAroundComponent {
  private readonly $object: GenericFunctionWithOriginalFunctionObject;
  private readonly afterPatch: AfterPatchFunction | undefined;
  private readonly handlerArgumentIndex: number | number[];
  private readonly longStackTracesDesktopComponent: LongStackTracesDesktopComponent;
  private readonly methodName: string;
  private readonly shouldConvertStringToFunction: boolean | undefined;
  private readonly stackFrameTitle: string;

  public constructor(params: AddLongStackTracesPatchComponentConstructorParams) {
    super();
    this.$object = params.$object;
    this.methodName = params.methodName;
    this.afterPatch = params.afterPatch;
    this.handlerArgumentIndex = params.handlerArgumentIndex;
    this.shouldConvertStringToFunction = params.shouldConvertStringToFunction;
    this.stackFrameTitle = params.stackFrameTitle;
    this.longStackTracesDesktopComponent = params.longStackTracesDesktopComponent;
  }

  public override onload(): void {
    this.registerMethodPatch({
      $object: this.$object,
      methodName: this.methodName,
      patchHandler: ({
        originalArguments,
        originalMethodBound,
        originalThis
      }) => {
        return this.patchWithLongStackTraces({
          originalArguments,
          originalMethodBound,
          originalThis
        });
      }
    });
  }

  private patchWithLongStackTraces(params: AddLongStackTracesPatchComponentPatchWithLongStackTracesParams): unknown {
    const handlerArgumentIndices = Array.isArray(this.handlerArgumentIndex) ? this.handlerArgumentIndex : [this.handlerArgumentIndex];
    let argumentsWithWrappedHandler: undefined | unknown[];
    // One capture per call, shared by its handlers: `then(onFulfilled, onRejected)` is scheduled from one place.
    let stackFrame: null | StackFrame = null;

    for (const handlerArgumentIndex of handlerArgumentIndices) {
      // This patch serves many signatures, so the handler's position comes from its configuration rather than a named binding.
      const handler = params.originalArguments[handlerArgumentIndex];

      let $function: GenericFunctionWithOriginalFunction;

      if (typeof handler === 'string' && this.shouldConvertStringToFunction) {
        $function = createFunction<GenericFunctionWithOriginalFunction>({
          functionBody: handler
        });
      } else if (typeof handler === 'function') {
        $function = handler as GenericFunctionWithOriginalFunction;
        if (isEngineCallback($function)) {
          continue;
        }
      } else if (isEventListenerObject(handler)) {
        $function = handler.handleEvent.bind(handler) as GenericFunctionWithOriginalFunction;
      } else {
        continue;
      }

      stackFrame ??= this.longStackTracesDesktopComponent.captureStackFrame(this.stackFrameTitle);
      if (!stackFrame) {
        // The heap guard paused capturing.
        break;
      }

      argumentsWithWrappedHandler ??= [...params.originalArguments];
      argumentsWithWrappedHandler[handlerArgumentIndex] = this.wrapWithStackTraces({
        ...params,
        // eslint-disable-next-line unicorn/name-replacements -- The rule's replacement `function` is a reserved word and cannot be a binding name.
        fn: $function,
        stackFrame
      });
    }

    return params.originalMethodBound(...(argumentsWithWrappedHandler ?? params.originalArguments));
  }

  private wrapWithStackTraces(params: AddLongStackTracesPatchComponentWrapWithStackTracesParams): GenericFunctionWithOriginalFunction {
    const { fn: $function, stackFrame } = params;
    const longStackTracesDesktopComponent = this.longStackTracesDesktopComponent;

    this.afterPatch?.({
      // eslint-disable-next-line unicorn/name-replacements -- The rule's replacement `function` is a reserved word and cannot be a binding name.
      fn: $function,
      originalArguments: params.originalArguments,
      originalThis: params.originalThis,
      wrappedFunction: wrappedFunction2
    });

    return Object.assign(wrappedFunction2, { originalFunction: $function });

    function wrappedFunction2(this: unknown, ...wrappedFunctionArguments: unknown[]): unknown {
      const previousParentStackFrame = longStackTracesDesktopComponent.parentStackFrame;
      longStackTracesDesktopComponent.parentStackFrame = stackFrame;

      try {
        return $function.apply(this, wrappedFunctionArguments);
      } finally {
        longStackTracesDesktopComponent.parentStackFrame = previousParentStackFrame;
      }
    }
  }
}

/**
 * Whether a callback is the engine's own: the resolving functions `new Promise` hands its executor, and the element
 * functions `Promise.all` and its siblings pass to each element's `then`. Their body is native, so no error can be
 * created inside them and a long stack trace for them would never be read; `Promise.all` over a vault's files wrapped
 * two of them per file. A bound function also reads as native, and its target may be anything, so it is still wrapped.
 *
 * @param callback - The callback.
 * @returns Whether it is an engine function that is not bound.
 */
function isEngineCallback(callback: GenericFunctionWithOriginalFunction): boolean {
  return !callback.name.startsWith(BOUND_FUNCTION_NAME_PREFIX) && functionToString.call(callback).endsWith(NATIVE_CODE_SUFFIX);
}
