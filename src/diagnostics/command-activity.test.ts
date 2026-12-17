import type {
  Command,
  Editor,
  MarkdownFileInfo
} from 'obsidian';

import { neverEnds } from '@mnaoumov/typescript-lib/async';
import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { CommandActivityTracker } from './command-activity.ts';

const MILLISECONDS_IN_SECOND = 1000;

interface Clock {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The tests move the clock.
  value: number;
}

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

interface TrackerHarness {
  readonly clock: Clock;
  readonly tracker: CommandActivityTracker;
}

function advance(clock: Clock, seconds: number): void {
  clock.value += seconds * MILLISECONDS_IN_SECOND;
}

function createDeferred(): Deferred {
  const resolvers: (() => void)[] = [];
  const promise = new Promise<void>((resolvePromise) => {
    resolvers.push(resolvePromise);
  });
  return {
    promise,
    resolve(): void {
      for (const resolvePromise of resolvers) {
        resolvePromise();
      }
    }
  };
}

function createTracker(): TrackerHarness {
  const clock: Clock = { value: 0 };
  return { clock, tracker: new CommandActivityTracker(() => clock.value) };
}

async function flushMicrotasks(): Promise<void> {
  await noopAsync();
  await noopAsync();
}

const EDITOR = castTo<Editor>({});
const CTX = castTo<MarkdownFileInfo>({});

describe('CommandActivityTracker', () => {
  it('should say nothing before the first command', () => {
    expect(createTracker().tracker.getActivity()).toBe('');
  });

  it('should report an async callback as running until it settles, then how long ago it ended and how long it ran', async () => {
    const { clock, tracker } = createTracker();
    const { promise, resolve } = createDeferred();
    const wrapped = tracker.wrapCommand(castTo<Command>({ callback: async () => promise, id: 'x:long' }));

    const result = wrapped.callback?.() as unknown;
    advance(clock, 42);
    expect(tracker.getActivity()).toBe('command x:long running 42s');

    advance(clock, 38);
    resolve();
    await result;
    await flushMicrotasks();
    advance(clock, 300);
    expect(tracker.getActivity()).toBe('command x:long ended 300s ago (ran 80s)');
  });

  it('should end a run when its promise rejects, and leave the rejection to the caller', async () => {
    const { clock, tracker } = createTracker();
    const error = new Error('failed');
    const wrapped = tracker.wrapCommand(castTo<Command>({
      callback: async () => {
        await noopAsync();
        throw error;
      },
      id: 'x:fail'
    }));

    const result = wrapped.callback?.() as Promise<void>;
    await expect(result).rejects.toBe(error);
    await flushMicrotasks();
    advance(clock, 5);
    expect(tracker.getActivity()).toBe('command x:fail ended 5s ago (ran 0s)');
  });

  it('should end a run whose callback throws, and rethrow', () => {
    const { tracker } = createTracker();
    const error = new Error('thrown');
    const wrapped = tracker.wrapCommand(castTo<Command>({
      callback: (): void => {
        throw error;
      },
      id: 'x:throw'
    }));

    expect(() => {
      wrapped.callback?.();
    }).toThrow(error);
    expect(tracker.getActivity()).toBe('command x:throw ended 0s ago (ran 0s)');
  });

  it('should keep the newest command when an older one settles later', async () => {
    const { clock, tracker } = createTracker();
    const { promise, resolve } = createDeferred();
    tracker.wrapCommand(castTo<Command>({ callback: async () => promise, id: 'x:old' })).callback?.();
    advance(clock, 1);
    tracker.wrapCommand(castTo<Command>({ callback: neverEnds, id: 'x:new' })).callback?.();
    resolve();
    await flushMicrotasks();
    advance(clock, 2);
    expect(tracker.getActivity()).toBe('command x:new running 2s');
  });

  it('should track a check callback only when it runs, not when it is asked whether it can', () => {
    const { tracker } = createTracker();
    const checkCallback = vi.fn((isChecking: boolean) => isChecking);
    const wrapped = tracker.wrapCommand(castTo<Command>({ checkCallback, id: 'x:check' }));

    expect(wrapped.checkCallback?.(true)).toBe(true);
    expect(tracker.getActivity()).toBe('');
    expect(wrapped.checkCallback?.(false)).toBe(false);
    expect(tracker.getActivity()).toBe('command x:check ended 0s ago (ran 0s)');
    expect(checkCallback.mock.calls).toEqual([[true], [false]]);
  });

  it('should track an editor callback with the editor and the context passed through', () => {
    const { tracker } = createTracker();
    const editorCallback = vi.fn();
    const wrapped = tracker.wrapCommand(castTo<Command>({ editorCallback, id: 'x:editor' }));

    wrapped.editorCallback?.(EDITOR, CTX);
    expect(editorCallback).toHaveBeenCalledWith(EDITOR, CTX);
    expect(tracker.getActivity()).toBe('command x:editor ended 0s ago (ran 0s)');
  });

  it('should track an editor check callback only when it runs', () => {
    const { tracker } = createTracker();
    const checkEditorCommand = vi.fn(() => true);
    const wrapped = tracker.wrapCommand(castTo<Command>({ editorCheckCallback: checkEditorCommand, id: 'x:editor-check' }));

    wrapped.editorCheckCallback?.(true, EDITOR, CTX);
    expect(tracker.getActivity()).toBe('');
    wrapped.editorCheckCallback?.(false, EDITOR, CTX);
    expect(checkEditorCommand.mock.calls).toEqual([[true, EDITOR, CTX], [false, EDITOR, CTX]]);
    expect(tracker.getActivity()).toBe('command x:editor-check ended 0s ago (ran 0s)');
  });

  it('should leave the command itself untouched and inherit its other members', () => {
    const { tracker } = createTracker();
    const callback = vi.fn();
    const command = castTo<Command>({ callback, id: 'x:plain', name: 'Plain' });
    const wrapped = tracker.wrapCommand(command);

    expect(wrapped).not.toBe(command);
    expect(command.callback).toBe(callback);
    expect(wrapped.id).toBe('x:plain');
    expect(wrapped.name).toBe('Plain');
    expect(Object.hasOwn(wrapped, 'checkCallback')).toBe(false);
  });
});
