import { noop } from '@mnaoumov/typescript-lib/function';
import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { EventListenerRegistration } from './event-listener-registry.ts';

import { EventListenerRegistry } from './event-listener-registry.ts';

function createRegistration(): EventListenerRegistration {
  return { callback: noop, isCapture: false, options: {}, target: new EventTarget(), type: 'test', wrappedListener: noop };
}

describe('EventListenerRegistry', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should find, delete and take registrations', () => {
    const registry = new EventListenerRegistry();
    const first = createRegistration();
    const second = createRegistration();
    registry.add(first);
    registry.add(second);
    expect(registry.get(first)).toBe(first);

    registry.delete(first);
    expect(registry.get(first)).toBeNull();
    expect(registry.takeAll()).toEqual([second]);
    expect(registry.get(second)).toBeNull();
    expect(registry.takeAll()).toEqual([]);
  });

  it('should ignore the deletion of a registration it does not hold', () => {
    const registry = new EventListenerRegistry();
    const registration = createRegistration();
    registry.add(registration);
    registry.delete(createRegistration());
    expect(registry.takeAll()).toEqual([registration]);
  });

  it('should skip a registration that was garbage-collected, and forget its reference', () => {
    type FinalizationCallback = (heldValue: unknown) => void;
    const deref = vi.fn(() => undefined);
    let finalizationCallback: FinalizationCallback = noop;
    const heldValues: unknown[] = [];
    vi.stubGlobal(
      'WeakRef',
      class {
        public readonly deref = deref;
      }
    );
    vi.stubGlobal(
      'FinalizationRegistry',
      class {
        public constructor(callback: FinalizationCallback) {
          finalizationCallback = callback;
        }

        public register(_target: unknown, heldValue: unknown): void {
          heldValues.push(heldValue);
        }
      }
    );

    const registry = new EventListenerRegistry();
    registry.add(createRegistration());
    registry.add(createRegistration());
    finalizationCallback(heldValues[0]);
    expect(registry.takeAll()).toEqual([]);
    expect(deref).toHaveBeenCalledOnce();
  });
});
