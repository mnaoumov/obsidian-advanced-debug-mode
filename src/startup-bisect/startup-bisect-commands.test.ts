import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { StartupBisectComponent } from './startup-bisect-component.ts';

import {
  CancelStartupBisectCommandHandler,
  ShowStartupBisectResultCommandHandler,
  StartStartupBisectCommandHandler
} from './startup-bisect-commands.ts';

describe('StartStartupBisectCommandHandler', () => {
  it('should open the start modal while no bisect runs', () => {
    const openStartModal = vi.fn();
    let isRunning = true;
    const command = new StartStartupBisectCommandHandler(castTo<StartupBisectComponent>({ isRunning: () => isRunning, openStartModal })).buildCommand();

    expect(command.id).toBe('start-startup-bisect');
    expect(command.name).toBe('Start startup bisect');
    expect(command.checkCallback?.(true)).toBe(false);
    isRunning = false;
    expect(command.checkCallback?.(true)).toBe(true);
    command.checkCallback?.(false);
    expect(openStartModal).toHaveBeenCalledOnce();
  });
});

describe('CancelStartupBisectCommandHandler', () => {
  it('should cancel a running bisect', () => {
    const cancel = vi.fn(() => noopAsync());
    let isRunning = false;
    const command = new CancelStartupBisectCommandHandler(castTo<StartupBisectComponent>({ cancel, isRunning: () => isRunning })).buildCommand();

    expect(command.id).toBe('cancel-startup-bisect');
    expect(command.checkCallback?.(true)).toBe(false);
    isRunning = true;
    command.checkCallback?.(false);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('ShowStartupBisectResultCommandHandler', () => {
  it('should open the last result when there is one', () => {
    const openLastResult = vi.fn();
    let lastResult: null | object = null;
    const command = new ShowStartupBisectResultCommandHandler(castTo<StartupBisectComponent>({ getLastResult: () => lastResult, openLastResult })).buildCommand();

    expect(command.id).toBe('show-startup-bisect-result');
    expect(command.checkCallback?.(true)).toBe(false);
    lastResult = {};
    command.checkCallback?.(false);
    expect(openLastResult).toHaveBeenCalledOnce();
  });
});
