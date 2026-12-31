import type { Mock } from 'vitest';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';

import {
  createHeapProfilerClient,
  DebuggerHeapProfilerClient
} from './heap-profiler-client.ts';

const PROFILE = { head: { callFrame: { functionName: '(root)', url: '' }, children: [], selfSize: 0 } };

interface MockDebugger extends RendererDebugger {
  readonly attach: Mock<() => void>;
  readonly detach: Mock<() => void>;
  readonly isAttached: Mock<() => boolean>;
  readonly sendCommand: Mock<(method: string, commandParams?: object) => Promise<unknown>>;
}

function createDebugger(isAttachedAtStart: boolean): MockDebugger {
  let isAttached = isAttachedAtStart;
  const sendCommand = vi.fn<(method: string, commandParams?: object) => Promise<unknown>>((method) => Promise.resolve(method === 'HeapProfiler.stopSampling' ? { profile: PROFILE } : {}));
  return {
    attach: vi.fn<() => void>(() => {
      isAttached = true;
    }),
    detach: vi.fn<() => void>(() => {
      isAttached = false;
    }),
    isAttached: vi.fn<() => boolean>(() => isAttached),
    isDevToolsOpen: () => false,
    sendCommand,
    sendCommandsForJson: async (commands) => JSON.stringify(await Promise.all(commands.map(({ method, params }) => params ? sendCommand(method, params) : sendCommand(method))))
  };
}

describe('DebuggerHeapProfilerClient', () => {
  it('should attach, sample with collected objects kept, and detach on stop', async () => {
    const electronDebugger = createDebugger(false);
    const client = new DebuggerHeapProfilerClient(electronDebugger);

    await client.startSampling();
    expect(electronDebugger.attach).toHaveBeenCalledOnce();
    expect(electronDebugger.sendCommand).toHaveBeenCalledWith('HeapProfiler.enable');
    expect(electronDebugger.sendCommand).toHaveBeenCalledWith('HeapProfiler.startSampling', {
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
      samplingInterval: 32_768
    });

    expect(await client.stopSampling()).toEqual(PROFILE);
    expect(electronDebugger.detach).toHaveBeenCalledOnce();
  });

  it('should collect garbage under an attachment of its own', async () => {
    const electronDebugger = createDebugger(false);
    const client = new DebuggerHeapProfilerClient(electronDebugger);

    await client.collectGarbage();
    expect(electronDebugger.sendCommand).toHaveBeenCalledWith('HeapProfiler.collectGarbage');
    expect(electronDebugger.detach).toHaveBeenCalledOnce();
  });

  it('should keep the sampler attached through a collection', async () => {
    const electronDebugger = createDebugger(false);
    const client = new DebuggerHeapProfilerClient(electronDebugger);

    await client.startSampling();
    await client.collectGarbage();
    expect(electronDebugger.detach).not.toHaveBeenCalled();
    await client.stopSampling();
    expect(electronDebugger.detach).toHaveBeenCalledOnce();
  });

  it('should leave a debugger someone else attached alone', async () => {
    const electronDebugger = createDebugger(true);
    const client = new DebuggerHeapProfilerClient(electronDebugger);

    await client.startSampling();
    await client.stopSampling();
    expect(electronDebugger.attach).not.toHaveBeenCalled();
    expect(electronDebugger.detach).not.toHaveBeenCalled();
  });
});

describe('createHeapProfilerClient', () => {
  it('should reach the debugger of the window web contents', () => {
    const electronDebugger = createDebugger(false);
    const win = castTo<Window>({ electron: { remote: { getCurrentWebContents: () => ({ debugger: electronDebugger }) } } });

    expect(createHeapProfilerClient(win)).toBeInstanceOf(DebuggerHeapProfilerClient);
  });

  it('should return null without Electron', () => {
    expect(createHeapProfilerClient(castTo<Window>({}))).toBeNull();
    expect(createHeapProfilerClient(castTo<Window>({ electron: { remote: { getCurrentWebContents: () => ({}) } } }))).toBeNull();
  });
});
