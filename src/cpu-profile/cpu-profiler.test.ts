import type { Mock } from 'vitest';

import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { CpuProfile } from './cpu-profile.ts';

import { recordCpuProfile } from './cpu-profiler.ts';

const PROFILE: CpuProfile = { endTime: 1, nodes: [], startTime: 0 };

interface MockDebugger extends RendererDebugger {
  readonly attach: Mock<(protocolVersion?: string) => void>;
  readonly detach: Mock<() => void>;
  readonly sendCommand: Mock<(method: string, commandParams?: object) => Promise<unknown>>;
}

function createDebugger(isAttachedAtStart: boolean): MockDebugger {
  let isAttached = isAttachedAtStart;
  const sendCommand = vi.fn<(method: string, commandParams?: object) => Promise<unknown>>((method: string) => Promise.resolve(method === 'Profiler.stop' ? { profile: PROFILE } : {}));
  return {
    attach: vi.fn<(protocolVersion?: string) => void>(() => {
      isAttached = true;
    }),
    detach: vi.fn<() => void>(() => {
      isAttached = false;
    }),
    isAttached: () => isAttached,
    isDevToolsOpen: () => false,
    sendCommand,
    sendCommandsForJson: async (commands) => JSON.stringify(await Promise.all(commands.map(({ method, params }) => params ? sendCommand(method, params) : sendCommand(method))))
  };
}

describe('recordCpuProfile', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should attach, record for the duration, stop and detach', async () => {
    vi.useFakeTimers();
    const cdp = createDebugger(false);
    const promise = recordCpuProfile({ debugger: cdp, durationInMilliseconds: 5000, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(4999);
    expect(cdp.sendCommand).not.toHaveBeenCalledWith('Profiler.stop');
    await vi.advanceTimersByTimeAsync(1);

    await expect(promise).resolves.toEqual(PROFILE);
    expect(cdp.attach).toHaveBeenCalledWith('1.3');
    expect(cdp.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Profiler.enable', 'Profiler.setSamplingInterval', 'Profiler.start', 'Profiler.stop']);
    expect(cdp.detach).toHaveBeenCalledOnce();
  });

  it('should stop early on abort, and leave a debugger another tool attached alone', async () => {
    const cdp = createDebugger(true);
    const abortController = new AbortController();
    const promise = recordCpuProfile({ debugger: cdp, durationInMilliseconds: 60_000, signal: abortController.signal });
    abortController.abort();

    await expect(promise).resolves.toEqual(PROFILE);
    expect(cdp.attach).not.toHaveBeenCalled();
    expect(cdp.detach).not.toHaveBeenCalled();
  });

  it('should not wait when the signal is already aborted, and detach after a failure', async () => {
    const cdp = createDebugger(false);
    cdp.sendCommand.mockRejectedValueOnce(new Error('boom'));
    const abortController = new AbortController();
    abortController.abort();

    await expect(recordCpuProfile({ debugger: cdp, durationInMilliseconds: 60_000, signal: abortController.signal })).rejects.toThrow('boom');
    expect(cdp.detach).toHaveBeenCalledOnce();
  });

  it('should report when the recording has started', async () => {
    const cdp = createDebugger(false);
    const abortController = new AbortController();
    const onStarted = vi.fn(() => {
      expect(cdp.sendCommand).toHaveBeenLastCalledWith('Profiler.start');
      abortController.abort();
    });

    await expect(recordCpuProfile({ debugger: cdp, durationInMilliseconds: 60_000, onStarted, signal: abortController.signal })).resolves.toEqual(PROFILE);
    expect(onStarted).toHaveBeenCalledOnce();
  });
});
