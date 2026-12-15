import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { RendererDebugger } from './renderer-debugger.ts';

import {
  registerBackgroundProfiler,
  withExclusiveProfiler
} from './profiler-lease.ts';

describe('withExclusiveProfiler', () => {
  it('should pause the registered background recording around the recording, even when it fails', async () => {
    const cdp = castTo<RendererDebugger>({});
    const background = { pause: vi.fn(() => noopAsync()), resume: vi.fn() };
    const unregister = registerBackgroundProfiler(cdp, background);

    await expect(withExclusiveProfiler(cdp, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(background.pause).toHaveBeenCalledOnce();
    expect(background.resume).toHaveBeenCalledOnce();

    unregister();
    await withExclusiveProfiler(cdp, () => noopAsync());
    expect(background.pause).toHaveBeenCalledOnce();
  });

  it('should leave a newer registration in place when an older one unregisters', async () => {
    const cdp = castTo<RendererDebugger>({});
    const older = { pause: vi.fn(() => noopAsync()), resume: vi.fn() };
    const newer = { pause: vi.fn(() => noopAsync()), resume: vi.fn() };
    const unregisterOlder = registerBackgroundProfiler(cdp, older);
    registerBackgroundProfiler(cdp, newer);
    unregisterOlder();

    await withExclusiveProfiler(cdp, () => noopAsync());
    expect(newer.pause).toHaveBeenCalledOnce();
    expect(older.pause).not.toHaveBeenCalled();
  });
});
