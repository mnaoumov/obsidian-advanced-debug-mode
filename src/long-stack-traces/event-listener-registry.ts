import { MultiWeakMap } from './multi-weak-map.ts';

/**
 * What tells one listener of a target from another, as `removeEventListener` matches them.
 */
export interface EventListenerKey {
  readonly callback: EventListenerOrEventListenerObject;
  readonly isCapture: boolean;
  readonly target: EventTarget;
  readonly type: string;
}

/**
 * A listener that is attached through a wrapper.
 */
export interface EventListenerRegistration extends EventListenerKey {
  readonly options: AddEventListenerOptions;
  readonly wrappedListener: EventListener;
}

/**
 * The listeners attached through a wrapper, in the order they were added.
 *
 * It keeps no target, callback or wrapper alive: the lookup map holds a registration only while its target and its
 * callback live, and the ordered list holds it weakly. An attached wrapper keeps its own registration alive.
 */
export class EventListenerRegistry {
  private readonly finalizationRegistry = new FinalizationRegistry<WeakRef<EventListenerRegistration>>((registrationRef) => {
    this.registrationRefs.delete(registrationRef);
  });

  private readonly registrationRefMap = new WeakMap<EventListenerRegistration, WeakRef<EventListenerRegistration>>();
  private readonly registrationRefs = new Set<WeakRef<EventListenerRegistration>>();
  private readonly registrations = new MultiWeakMap<
    [target: EventTarget, callback: EventListenerOrEventListenerObject, type: string, isCapture: boolean],
    EventListenerRegistration
  >();

  public add(registration: EventListenerRegistration): void {
    const registrationRef = new WeakRef(registration);
    this.registrations.set(toKeys(registration), registration);
    this.registrationRefMap.set(registration, registrationRef);
    this.registrationRefs.add(registrationRef);
    this.finalizationRegistry.register(registration, registrationRef);
  }

  public delete(registration: EventListenerRegistration): void {
    this.registrations.delete(toKeys(registration));
    const registrationRef = this.registrationRefMap.get(registration);
    if (registrationRef) {
      this.registrationRefs.delete(registrationRef);
    }
  }

  /**
   * Finds the wrapper a listener is attached through.
   *
   * @param key - The listener.
   * @returns The registration, or `null` when the listener is not attached through a wrapper.
   */
  public get(key: EventListenerKey): EventListenerRegistration | null {
    const registration = this.registrations.get(toKeys(key));
    if (!registration) {
      return null;
    }

    if (!isAttached(registration)) {
      this.delete(registration);
      return null;
    }

    return registration;
  }

  /**
   * Empties the registry.
   *
   * @returns The listeners that were still attached, in the order they were added.
   */
  public takeAll(): EventListenerRegistration[] {
    const registrations: EventListenerRegistration[] = [];
    for (const registrationRef of this.registrationRefs) {
      const registration = registrationRef.deref();
      if (!registration) {
        continue;
      }

      this.registrations.delete(toKeys(registration));
      if (isAttached(registration)) {
        registrations.push(registration);
      }
    }

    this.registrationRefs.clear();
    return registrations;
  }
}

/**
 * The listeners known to be attached as they are, with no wrapper. The browser cannot be asked for them.
 *
 * One stays here after the browser detached it by itself (`once`, `signal`), or after it was removed while the patch
 * was off, so this says that a listener may be attached, not that it is. It keeps no target and no callback alive.
 */
export class UnwrappedEventListeners {
  private readonly listeners = new MultiWeakMap<
    [target: EventTarget, callback: EventListenerOrEventListenerObject, type: string, isCapture: boolean],
    true
  >();

  public add(key: EventListenerKey): void {
    this.listeners.set(toKeys(key), true);
  }

  public delete(key: EventListenerKey): void {
    this.listeners.delete(toKeys(key));
  }

  public has(key: EventListenerKey): boolean {
    return this.listeners.get(toKeys(key)) ?? false;
  }
}

// The browser detaches a listener itself once its signal aborts, and tells nobody.
function isAttached(registration: EventListenerRegistration): boolean {
  return !registration.options.signal?.aborted;
}

function toKeys(key: EventListenerKey): [EventTarget, EventListenerOrEventListenerObject, string, boolean] {
  return [key.target, key.callback, key.type, key.isCapture];
}
