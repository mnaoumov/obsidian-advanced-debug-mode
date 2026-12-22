import type { Mock } from 'vitest';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { runInThisContext as nodeRunInThisContext } from 'node:vm';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { RendererDebugger } from './renderer-debugger.ts';

import {
  acquireDebuggerAttachment,
  getWindowDebugger
} from './renderer-debugger.ts';

interface MockDebugger extends RendererDebugger {
  readonly attach: Mock<(protocolVersion?: string) => void>;
  readonly detach: Mock<() => void>;
  readonly sendCommand: Mock<(method: string, commandParams?: object) => Promise<unknown>>;
}

interface WindowHarness {
  readonly electronDebugger: MockDebugger;
  readonly isDevToolsOpened: Mock<() => boolean>;
  readonly runInThisContext: Mock<(code: string) => unknown>;
  readonly win: Window;
}

function createDebugger(isAttachedAtStart: boolean): MockDebugger {
  let isAttached = isAttachedAtStart;
  return {
    attach: vi.fn<(protocolVersion?: string) => void>(() => {
      isAttached = true;
    }),
    detach: vi.fn<() => void>(() => {
      isAttached = false;
    }),
    isAttached: () => isAttached,
    isDevToolsOpen: () => false,
    sendCommand: vi.fn<(method: string, commandParams?: object) => Promise<unknown>>(() => Promise.resolve({})),
    sendCommandsForJson: () => Promise.resolve('[]')
  };
}

function createWindow(): WindowHarness {
  const electronDebugger = createDebugger(false);
  electronDebugger.sendCommand.mockImplementation((method) => Promise.resolve({ method }));
  const isDevToolsOpened = vi.fn<() => boolean>(() => false);
  // The real source, evaluated as the main process would.
  const runInThisContext = vi.fn<(code: string) => unknown>((code) => nodeRunInThisContext(code));
  const win = castTo<Window>({
    electron: {
      remote: {
        getCurrentWebContents: () => ({ debugger: electronDebugger, isDevToolsOpened }),
        require: () => ({ runInThisContext })
      }
    }
  });
  return { electronDebugger, isDevToolsOpened, runInThisContext, win };
}

describe('acquireDebuggerAttachment', () => {
  it('should attach once and detach after the last release', () => {
    const rendererDebugger = createDebugger(false);

    const releaseSampler = acquireDebuggerAttachment(rendererDebugger);
    const releaseCpuProfile = acquireDebuggerAttachment(rendererDebugger);
    expect(rendererDebugger.attach).toHaveBeenCalledExactlyOnceWith('1.3');

    releaseSampler();
    releaseSampler();
    expect(rendererDebugger.detach).not.toHaveBeenCalled();

    releaseCpuProfile();
    expect(rendererDebugger.detach).toHaveBeenCalledOnce();
  });

  it('should attach again after a full release', () => {
    const rendererDebugger = createDebugger(false);

    acquireDebuggerAttachment(rendererDebugger)();
    acquireDebuggerAttachment(rendererDebugger)();
    expect(rendererDebugger.attach).toHaveBeenCalledTimes(2);
    expect(rendererDebugger.detach).toHaveBeenCalledTimes(2);
  });

  it('should leave a debugger someone else attached alone', () => {
    const rendererDebugger = createDebugger(true);

    const release = acquireDebuggerAttachment(rendererDebugger);
    release();
    expect(rendererDebugger.attach).not.toHaveBeenCalled();
    expect(rendererDebugger.detach).not.toHaveBeenCalled();
  });
});

describe('getWindowDebugger', () => {
  it('should return null where there is no debugger', () => {
    expect(getWindowDebugger(castTo<Window>({}))).toBeNull();
    expect(getWindowDebugger(castTo<Window>({ electron: {} }))).toBeNull();
    expect(getWindowDebugger(castTo<Window>({ electron: { remote: { getCurrentWebContents: () => ({}) } } }))).toBeNull();
  });

  it('should give the same object for the same window, and pass the calls on', async () => {
    const { electronDebugger, isDevToolsOpened, win } = createWindow();
    const rendererDebugger = getWindowDebugger(win);
    expect(getWindowDebugger(win)).toBe(rendererDebugger);

    rendererDebugger?.attach('1.3');
    expect(electronDebugger.attach).toHaveBeenCalledWith('1.3');
    expect(rendererDebugger?.isAttached()).toBe(true);
    rendererDebugger?.detach();
    expect(electronDebugger.detach).toHaveBeenCalledOnce();

    expect(rendererDebugger?.isDevToolsOpen()).toBe(false);
    isDevToolsOpened.mockReturnValue(true);
    expect(rendererDebugger?.isDevToolsOpen()).toBe(true);

    await expect(rendererDebugger?.sendCommand('Debugger.enable', { a: 1 })).resolves.toEqual({ method: 'Debugger.enable' });
    expect(electronDebugger.sendCommand).toHaveBeenCalledWith('Debugger.enable', { a: 1 });
  });

  it('should read DevTools as closed where the window cannot tell', () => {
    const electronDebugger = createDebugger(false);
    const win = castTo<Window>({ electron: { remote: { getCurrentWebContents: () => ({ debugger: electronDebugger }) } } });
    expect(getWindowDebugger(win)?.isDevToolsOpen()).toBe(false);
  });

  it('should send several commands without waiting in between and get their results as JSON', async () => {
    const { electronDebugger, runInThisContext, win } = createWindow();
    const resolvers: (() => void)[] = [];
    electronDebugger.sendCommand.mockImplementation((method) =>
      new Promise((resolve) => {
        resolvers.push(() => {
          resolve({ method });
        });
      })
    );
    const rendererDebugger = getWindowDebugger(win);

    const promise = rendererDebugger?.sendCommandsForJson([{ method: 'Profiler.stop' }, { method: 'Profiler.start', params: { a: 1 } }]);
    expect(electronDebugger.sendCommand.mock.calls).toEqual([['Profiler.stop', undefined], ['Profiler.start', { a: 1 }]]);
    for (const resolver of resolvers) {
      resolver();
    }
    await expect(promise).resolves.toBe('[{"method":"Profiler.stop"},{"method":"Profiler.start"}]');

    electronDebugger.sendCommand.mockRejectedValue(new Error('detached'));
    await expect(rendererDebugger?.sendCommandsForJson([{ method: 'Profiler.stop' }])).rejects.toThrow('detached');
    // The function is made in the main process once.
    expect(runInThisContext).toHaveBeenCalledOnce();
  });
});
