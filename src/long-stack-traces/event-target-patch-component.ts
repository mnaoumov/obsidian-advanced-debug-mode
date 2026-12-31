import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';

import type {
  LongStackTracesDesktopComponent,
  StackFrame
} from './desktop-long-stack-traces-component.ts';
import type {
  EventListenerKey,
  EventListenerRegistration
} from './event-listener-registry.ts';
import type { GenericFunctionWithOriginalFunction } from './types.ts';

import {
  EventListenerRegistry,
  UnwrappedEventListeners
} from './event-listener-registry.ts';
import { isEventListenerObject } from './event-listener.ts';
import {
  isEngineCallback,
  wrapWithStackFrame
} from './wrapped-callback.ts';

type AddEventListenerArguments = Parameters<EventTarget['addEventListener']>;

interface EventTargetPatchComponentCreateRegistrationParams {
  readonly key: EventListenerKey;
  readonly options: AddEventListenerOptions;
  readonly stackFrame: StackFrame;
}

// Shared by all instances, because every settings save replaces the component, and the listeners stay attached.
const unwrappedEventListeners = new UnwrappedEventListeners();

/**
 * Wraps the listeners added while it is loaded, so that each one runs under the stack frame it was added from.
 *
 * On unload every wrapper that is still attached is replaced by the listener it stands for. The native
 * `removeEventListener` is back then, and it knows only the function that was really attached, so without that each of
 * those listeners, Obsidian's and every plugin's, would stay for good.
 */
export class EventTargetPatchComponent extends MonkeyAroundComponent {
  private readonly longStackTracesDesktopComponent: LongStackTracesDesktopComponent;
  private readonly registry = new EventListenerRegistry();

  public constructor(longStackTracesDesktopComponent: LongStackTracesDesktopComponent) {
    super();
    this.longStackTracesDesktopComponent = longStackTracesDesktopComponent;
  }

  public override onload(): void {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Called with an explicit `this` through `call`.
    const { addEventListener, removeEventListener } = EventTarget.prototype;

    this.registerMethodPatch({
      $object: EventTarget.prototype,
      methodName: 'addEventListener',
      patchHandler: ({ fallback, originalArguments, originalThis }) => {
        const [type, callback, options] = originalArguments;
        const key = createKey(originalThis, originalArguments);
        if (!key) {
          fallback();
          return;
        }

        const existingRegistration = this.registry.get(key);
        if (existingRegistration) {
          // The same wrapper again, so the browser ignores the call as it does for a listener that is already there.
          addEventListener.call(key.target, type, existingRegistration.wrappedListener, options);
          return;
        }

        const optionsCopy = copyOptions(options);
        if (optionsCopy.signal?.aborted || unwrappedEventListeners.has(key)) {
          // The browser ignores the call, or keeps the listener that is already there with the options it was added with.
          fallback();
          return;
        }

        const stackFrame = canWrap(key.callback) ? this.longStackTracesDesktopComponent.captureLongLivedStackFrame('addEventListener') : null;
        if (!stackFrame) {
          // There is nothing to wrap, or the heap guard paused capturing.
          fallback();
          unwrappedEventListeners.add(key);
          return;
        }

        const registration = this.createRegistration({ key, options: optionsCopy, stackFrame });
        // The listener may be attached as it is, from while the feature was off. Beside its wrapper it would run twice.
        removeEventListener.call(key.target, type, callback, options);
        addEventListener.call(key.target, type, registration.wrappedListener, options);
        this.registry.add(registration);
      }
    });

    this.registerMethodPatch({
      $object: EventTarget.prototype,
      methodName: 'removeEventListener',
      patchHandler: ({ fallback, originalArguments, originalThis }) => {
        const [type, , options] = originalArguments;
        const key = createKey(originalThis, originalArguments);
        const registration = key && this.registry.get(key);
        if (!registration) {
          fallback();
          if (key) {
            unwrappedEventListeners.delete(key);
          }
          return;
        }

        removeEventListener.call(registration.target, type, registration.wrappedListener, options);
        this.registry.delete(registration);
      }
    });

    this.register(() => {
      for (const registration of this.registry.takeAll()) {
        const { callback, options, target, type, wrappedListener } = registration;
        removeEventListener.call(target, type, wrappedListener, options);
        addEventListener.call(target, type, callback, options);
        unwrappedEventListeners.add(registration);
      }
    });
  }

  private createRegistration(params: EventTargetPatchComponentCreateRegistrationParams): EventListenerRegistration {
    const { key, options, stackFrame } = params;
    const { callback } = key;
    const registry = this.registry;

    const registration: EventListenerRegistration = {
      ...key,
      options,
      wrappedListener: wrapWithStackFrame({
        // eslint-disable-next-line unicorn/name-replacements -- The rule's replacement `function` is a reserved word and cannot be a binding name.
        fn: listener as GenericFunctionWithOriginalFunction,
        longStackTracesDesktopComponent: this.longStackTracesDesktopComponent,
        stackFrame
      })
    };
    return registration;

    // Refers to the registration, which so lives as long as the wrapper is attached.
    function listener(this: unknown, $event: Event): void {
      if (registration.options.once) {
        // The browser has detached it already.
        registry.delete(registration);
      }

      if (typeof callback === 'function') {
        callback.call(this, $event);
      } else {
        // Read now, not when the listener was added: `handleEvent` may be replaced meanwhile.
        callback.handleEvent($event);
      }
    }
  }
}

function canWrap(callback: EventListenerOrEventListenerObject): boolean {
  return typeof callback === 'function' ? !isEngineCallback(callback as GenericFunctionWithOriginalFunction) : isEventListenerObject(callback);
}

/**
 * Copies what the browser reads from the options, because the caller may change or reuse the object.
 *
 * @param options - The options, or the `capture` flag alone.
 * @returns The copy. A member that was not given stays `undefined`, which leaves the default to the browser.
 */
function copyOptions(options: AddEventListenerOptions | boolean | undefined): AddEventListenerOptions {
  if (typeof options !== 'object') {
    return { capture: !!options };
  }

  // `null` is valid at run time.
  const { capture, once, passive, signal } = (options as AddEventListenerOptions | null) ?? {};
  return { capture, once, passive, signal } as AddEventListenerOptions;
}

function createKey(target: EventTarget | undefined, $arguments: AddEventListenerArguments): EventListenerKey | null {
  const [type, callback, options] = $arguments;
  if (!callback) {
    return null;
  }

  return {
    callback,
    isCapture: !!copyOptions(options).capture,
    // A bare `addEventListener(...)` call has no `this`, and the browser takes the main window for it.

    target: target ?? window,
    type
  };
}
