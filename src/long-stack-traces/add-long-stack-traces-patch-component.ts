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

import {
  isEngineCallback,
  wrapWithStackFrame
} from './wrapped-callback.ts';

interface AddLongStackTracesPatchComponentConstructorParams {
  readonly $object: GenericFunctionWithOriginalFunctionObject;
  readonly handlerArgumentIndex: number | number[];
  /**
   * Whether the callback stays registered after it ran, as an interval's does.
   */
  readonly isLongLived: boolean;
  readonly longStackTracesDesktopComponent: LongStackTracesDesktopComponent;
  readonly methodName: string;
  readonly shouldConvertStringToFunction: boolean | undefined;
  readonly stackFrameTitle: string;
}

interface AddLongStackTracesPatchComponentPatchWithLongStackTracesParams {
  readonly originalArguments: unknown[];
  readonly originalMethodBound: GenericFunctionWithOriginalFunction;
}

export class AddLongStackTracesPatchComponent extends MonkeyAroundComponent {
  private readonly $object: GenericFunctionWithOriginalFunctionObject;
  private readonly handlerArgumentIndex: number | number[];
  private readonly isLongLived: boolean;
  private readonly longStackTracesDesktopComponent: LongStackTracesDesktopComponent;
  private readonly methodName: string;
  private readonly shouldConvertStringToFunction: boolean | undefined;
  private readonly stackFrameTitle: string;

  public constructor(params: AddLongStackTracesPatchComponentConstructorParams) {
    super();
    this.$object = params.$object;
    this.methodName = params.methodName;
    this.handlerArgumentIndex = params.handlerArgumentIndex;
    this.isLongLived = params.isLongLived;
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
        originalMethodBound
      }) => {
        return this.patchWithLongStackTraces({
          originalArguments,
          originalMethodBound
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
      } else {
        continue;
      }

      stackFrame ??= this.isLongLived
        ? this.longStackTracesDesktopComponent.captureLongLivedStackFrame(this.stackFrameTitle)
        : this.longStackTracesDesktopComponent.captureStackFrame(this.stackFrameTitle);
      if (!stackFrame) {
        // The heap guard paused capturing.
        break;
      }

      argumentsWithWrappedHandler ??= [...params.originalArguments];
      argumentsWithWrappedHandler[handlerArgumentIndex] = wrapWithStackFrame({
        // eslint-disable-next-line unicorn/name-replacements -- The rule's replacement `function` is a reserved word and cannot be a binding name.
        fn: $function,
        longStackTracesDesktopComponent: this.longStackTracesDesktopComponent,
        stackFrame
      });
    }

    return params.originalMethodBound(...(argumentsWithWrappedHandler ?? params.originalArguments));
  }
}
