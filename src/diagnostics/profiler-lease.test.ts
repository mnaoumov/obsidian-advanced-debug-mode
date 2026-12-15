import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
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

  it('should pause a background recording that registers while a recording runs, and resume it when that ends', async () => {
    const cdp = castTo<RendererDebugger>({});
    const background = { pause: vi.fn(() => noopAsync()), resume: vi.fn() };
    let unregister: () => void = noop;

    await withExclusiveProfiler(cdp, () => {
      unregister = registerBackgroundProfiler(cdp, background);
      expect(background.pause).toHaveBeenCalledOnce();
      expect(background.resume).not.toHaveBeenCalled();
      return noopAsync();
    });
    expect(background.resume).toHaveBeenCalledOnce();

    unregister();
    const later = { pause: vi.fn(() => noopAsync()), resume: vi.fn() };
    registerBackgroundProfiler(cdp, later);
    expect(later.pause).not.toHaveBeenCalled();
  });

  it('should resume only after the last of two overlapping recordings ends', async () => {
    const cdp = castTo<RendererDebugger>({});
    const background = { pause: vi.fn(() => noopAsync()), resume: vi.fn() };
    registerBackgroundProfiler(cdp, background);
    let endFirst: () => void = noop;
    const first = withExclusiveProfiler(cdp, () =>
      new Promise<void>((resolve) => {
        endFirst = resolve;
      }));
    await withExclusiveProfiler(cdp, () => noopAsync());
    expect(background.resume).not.toHaveBeenCalled();

    endFirst();
    await first;
    expect(background.resume).toHaveBeenCalledOnce();
  });
});
