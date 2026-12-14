import type { Mock } from 'vitest';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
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
    sendCommand: vi.fn<(method: string, commandParams?: object) => Promise<unknown>>(() => Promise.resolve({}))
  };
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
  it('should read the debugger through electron.remote, or return null', () => {
    const rendererDebugger = createDebugger(false);
    expect(getWindowDebugger(castTo<Window>({ electron: { remote: { getCurrentWebContents: () => ({ debugger: rendererDebugger }) } } }))).toBe(rendererDebugger);
    expect(getWindowDebugger(castTo<Window>({}))).toBeNull();
    expect(getWindowDebugger(castTo<Window>({ electron: { remote: { getCurrentWebContents: () => ({}) } } }))).toBeNull();
  });
});
