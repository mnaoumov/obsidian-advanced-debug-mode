import type {
  LongStackTracesDesktopComponent,
  StackFrame
} from './desktop-long-stack-traces-component.ts';
import type { GenericFunctionWithOriginalFunction } from './types.ts';

interface WrapWithStackFrameParams {
  // eslint-disable-next-line unicorn/name-replacements -- The rule's replacement `function` is a reserved word and cannot be a binding name.
  readonly fn: GenericFunctionWithOriginalFunction;
  readonly longStackTracesDesktopComponent: LongStackTracesDesktopComponent;
  readonly stackFrame: StackFrame;
}

const BOUND_FUNCTION_NAME_PREFIX = 'bound ';
const NATIVE_CODE_SUFFIX = '{ [native code] }';
// Read once, so a later replacement of `Function.prototype.toString` cannot change what the check sees.
// eslint-disable-next-line @typescript-eslint/unbound-method -- Called with an explicit `this` through `call`.
const functionToString = Function.prototype.toString;

/**
 * Whether a callback is the engine's own: the resolving functions `new Promise` hands its executor, and the element
 * functions `Promise.all` and its siblings pass to each element's `then`. Their body is native, so no error can be
 * created inside them and a long stack trace for them would never be read; `Promise.all` over a vault's files wrapped
 * two of them per file. A bound function also reads as native, and its target may be anything, so it is still wrapped.
 *
 * @param callback - The callback.
 * @returns Whether it is an engine function that is not bound.
 */
export function isEngineCallback(callback: GenericFunctionWithOriginalFunction): boolean {
  return !callback.name.startsWith(BOUND_FUNCTION_NAME_PREFIX) && functionToString.call(callback).endsWith(NATIVE_CODE_SUFFIX);
}

/**
 * Wraps a callback, so that errors created while it runs know the frame it was scheduled from.
 *
 * @param params - The callback and its frame.
 * @returns The wrapped callback.
 */
export function wrapWithStackFrame(params: WrapWithStackFrameParams): GenericFunctionWithOriginalFunction {
  const { fn: $function, longStackTracesDesktopComponent, stackFrame } = params;

  return Object.assign(wrappedFunction, { originalFunction: $function });

  function wrappedFunction(this: unknown, ...wrappedFunctionArguments: unknown[]): unknown {
    const previousParentStackFrame = longStackTracesDesktopComponent.parentStackFrame;
    longStackTracesDesktopComponent.parentStackFrame = stackFrame;

    try {
      return $function.apply(this, wrappedFunctionArguments);
    } finally {
      longStackTracesDesktopComponent.parentStackFrame = previousParentStackFrame;
    }
  }
}
