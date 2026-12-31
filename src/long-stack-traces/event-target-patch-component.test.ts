import { noop } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type {
  LongStackTracesDesktopComponent,
  StackFrame
} from './desktop-long-stack-traces-component.ts';

import { EventTargetPatchComponent } from './event-target-patch-component.ts';

const EVENT_TYPE = 'test';
const OUTER_STACK_FRAME: StackFrame = { capture: {}, executingPromise: null, parentStackFrame: undefined, title: 'outer' };
const STACK_FRAME: StackFrame = { capture: {}, executingPromise: null, parentStackFrame: undefined, title: 'addEventListener' };

describe('EventTargetPatchComponent', () => {
  let component: EventTargetPatchComponent;
  let captureLongLivedStackFrame: ReturnType<typeof vi.fn<LongStackTracesDesktopComponent['captureLongLivedStackFrame']>>;
  let longStackTracesDesktopComponent: LongStackTracesDesktopComponent;
  let target: EventTarget;

  beforeEach(() => {
    captureLongLivedStackFrame = vi.fn<LongStackTracesDesktopComponent['captureLongLivedStackFrame']>(() => STACK_FRAME);
    // Not a strict proxy, which does not keep what is written to a member it was created with.
    longStackTracesDesktopComponent = castTo<LongStackTracesDesktopComponent>({ captureLongLivedStackFrame, parentStackFrame: OUTER_STACK_FRAME });
    component = new EventTargetPatchComponent(longStackTracesDesktopComponent);
    target = new EventTarget();
    component.load();
  });

  afterEach(() => {
    component.unload();
  });

  function dispatch(): void {
    target.dispatchEvent(new Event(EVENT_TYPE));
  }

  it('should put the native methods back on unload', () => {
    const patchedMethods = [Reflect.get(EventTarget.prototype, 'addEventListener'), Reflect.get(EventTarget.prototype, 'removeEventListener')];
    component.unload();
    expect(Reflect.get(EventTarget.prototype, 'addEventListener')).not.toBe(patchedMethods[0]);
    expect(Reflect.get(EventTarget.prototype, 'removeEventListener')).not.toBe(patchedMethods[1]);
  });

  it('should run a listener under the frame it was added from, with its own `this`', () => {
    const seen: unknown[] = [];
    target.addEventListener(EVENT_TYPE, function listener(this: unknown): void {
      seen.push(this, longStackTracesDesktopComponent.parentStackFrame?.title);
    });
    dispatch();
    expect(seen[0]).toBe(target);
    expect(seen[1]).toBe(STACK_FRAME.title);
    expect(longStackTracesDesktopComponent.parentStackFrame?.title).toBe(OUTER_STACK_FRAME.title);
  });

  it.each([
    ['a function', (listener: () => void): EventListenerOrEventListenerObject => listener],
    ['a bound function', (listener: () => void): EventListenerOrEventListenerObject => listener.bind(null)],
    ['an object', (listener: () => void): EventListenerOrEventListenerObject => ({ handleEvent: listener })]
  ])('should remove %s listener while loaded, after the unload, and after a reload', (_name, toCallback) => {
    const listener = vi.fn();
    const callback = toCallback(() => {
      listener();
    });

    target.addEventListener(EVENT_TYPE, callback);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(1);
    target.removeEventListener(EVENT_TYPE, callback);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(1);

    target.addEventListener(EVENT_TYPE, callback);
    component.unload();
    dispatch();
    expect(listener).toHaveBeenCalledTimes(2);
    target.removeEventListener(EVENT_TYPE, callback);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(2);

    component.load();
    target.addEventListener(EVENT_TYPE, callback);
    component.unload();
    component.load();
    target.removeEventListener(EVENT_TYPE, callback);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('should not bring back on unload a listener that was removed', () => {
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener);
    target.removeEventListener(EVENT_TYPE, listener);
    component.unload();
    dispatch();
    expect(listener).not.toHaveBeenCalled();
  });

  it('should keep the order of the listeners on unload', () => {
    const calls: number[] = [];
    for (const index of [1, 2, 3]) {
      target.addEventListener(EVENT_TYPE, () => {
        calls.push(index);
      });
    }
    component.unload();
    dispatch();
    expect(calls).toEqual([1, 2, 3]);
  });

  it('should read `handleEvent` when the event is dispatched, and call it on its object', () => {
    const handleEvent = vi.fn();
    const callback = { handleEvent: noop as ($event: Event) => void };
    target.addEventListener(EVENT_TYPE, callback);
    callback.handleEvent = handleEvent;
    dispatch();
    expect(handleEvent).toHaveBeenCalledOnce();
    expect(handleEvent.mock.contexts[0]).toBe(callback);
  });

  it('should run a listener once when it is added again', () => {
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener);
    target.addEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(captureLongLivedStackFrame).toHaveBeenCalledTimes(1);
    target.removeEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('should run a listener once when it was already attached before the patch', () => {
    component.unload();
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener);
    component.load();
    target.addEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(1);
    target.removeEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('should keep the options of a listener that is added again after it was put back on unload', () => {
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener, { once: true });
    component.unload();
    // A settings save creates a new component.
    component = new EventTargetPatchComponent(longStackTracesDesktopComponent);
    component.load();
    target.addEventListener(EVENT_TYPE, listener);
    dispatch();
    dispatch();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('should keep the options of a listener that is added again after it was attached while capturing was paused', () => {
    captureLongLivedStackFrame.mockReturnValueOnce(null);
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener, { once: true });
    target.addEventListener(EVENT_TYPE, listener);
    dispatch();
    dispatch();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('should keep the options of a listener object that got its `handleEvent` before it is added again', () => {
    const handleEvent = vi.fn();
    const callback: Partial<EventListenerObject> = {};
    target.addEventListener(EVENT_TYPE, castTo<EventListenerObject>(callback), { once: true });
    callback.handleEvent = handleEvent;
    target.addEventListener(EVENT_TYPE, castTo<EventListenerObject>(callback));
    dispatch();
    dispatch();
    expect(handleEvent).toHaveBeenCalledOnce();
  });

  it('should wrap a listener again once it was removed after an unload put it back', () => {
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener);
    component.unload();
    component.load();
    target.removeEventListener(EVENT_TYPE, listener);
    captureLongLivedStackFrame.mockClear();
    target.addEventListener(EVENT_TYPE, listener);
    expect(captureLongLivedStackFrame).toHaveBeenCalledOnce();
    dispatch();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('should add once and remove a listener object whose `handleEvent` was cleared', () => {
    const handleEvent = vi.fn();
    const callback: Partial<EventListenerObject> = { handleEvent };
    target.addEventListener(EVENT_TYPE, castTo<EventListenerObject>(callback));
    delete callback.handleEvent;
    target.addEventListener(EVENT_TYPE, castTo<EventListenerObject>(callback));
    callback.handleEvent = handleEvent;
    dispatch();
    expect(handleEvent).toHaveBeenCalledOnce();

    delete callback.handleEvent;
    target.removeEventListener(EVENT_TYPE, castTo<EventListenerObject>(callback));
    callback.handleEvent = handleEvent;
    dispatch();
    expect(handleEvent).toHaveBeenCalledOnce();
  });

  it('should tell a capturing listener from a bubbling one', () => {
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener, { capture: true });
    target.addEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(2);

    target.removeEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(3);

    component.unload();
    target.removeEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledTimes(4);

    target.removeEventListener(EVENT_TYPE, listener, { capture: true });
    dispatch();
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('should run a `once` listener once, whether it fires before or after the unload', () => {
    const early = vi.fn();
    const late = vi.fn();
    target.addEventListener(EVENT_TYPE, early, { once: true });
    dispatch();
    target.addEventListener(EVENT_TYPE, late, { once: true });
    component.unload();
    dispatch();
    dispatch();
    expect(early).toHaveBeenCalledOnce();
    expect(late).toHaveBeenCalledOnce();
  });

  it('should take a `once` listener again after it fired', () => {
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener, { once: true });
    dispatch();
    target.addEventListener(EVENT_TYPE, listener, { once: true });
    dispatch();
    dispatch();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('should detach a listener when its signal aborts after the unload', () => {
    const abortController = new AbortController();
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener, { signal: abortController.signal });
    component.unload();
    dispatch();
    expect(listener).toHaveBeenCalledOnce();
    abortController.abort();
    dispatch();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('should not bring back on unload a listener whose signal aborted', () => {
    const abortController = new AbortController();
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener, { signal: abortController.signal });
    abortController.abort();
    component.unload();
    dispatch();
    expect(listener).not.toHaveBeenCalled();
  });

  it('should take a listener again after its signal aborted', () => {
    const abortController = new AbortController();
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener, { signal: abortController.signal });
    abortController.abort();
    target.addEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('should not capture a frame for a listener whose signal has already aborted', () => {
    target.addEventListener(EVENT_TYPE, noop, { signal: AbortSignal.abort() });
    expect(captureLongLivedStackFrame).not.toHaveBeenCalled();
  });

  it('should attach a listener as it is while capturing is paused', () => {
    captureLongLivedStackFrame.mockReturnValue(null);
    const listener = vi.fn();
    target.addEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledOnce();
    target.removeEventListener(EVENT_TYPE, listener);
    dispatch();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('should leave a missing listener and an engine function to the browser', () => {
    target.addEventListener(EVENT_TYPE, null);
    target.addEventListener(EVENT_TYPE, castTo<EventListener>(Math.abs));
    target.removeEventListener(EVENT_TYPE, castTo<EventListener>(Math.abs));
    target.removeEventListener(EVENT_TYPE, null);
    expect(captureLongLivedStackFrame).not.toHaveBeenCalled();
  });

  it('should take a call without `this` for the main window, and `null` for no options', () => {
    const listener = vi.fn();
    // Through the prototype, because the test environment's window has its own copies of the methods.
    Reflect.apply(EventTarget.prototype.addEventListener, undefined, castTo<Parameters<EventTarget['addEventListener']>>([EVENT_TYPE, listener, null]));
    window.dispatchEvent(new Event(EVENT_TYPE));
    expect(listener).toHaveBeenCalledOnce();
    Reflect.apply(EventTarget.prototype.removeEventListener, window, [EVENT_TYPE, listener]);
    window.dispatchEvent(new Event(EVENT_TYPE));
    expect(listener).toHaveBeenCalledOnce();
  });
});
