import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { FreezeMonitorComponent } from './freeze-monitor-component.ts';

import { ShowFreezeHistoryCommandHandler } from './show-freeze-history-command.ts';

describe('ShowFreezeHistoryCommandHandler', () => {
  it('should open the freeze history', () => {
    const openHistory = vi.fn();
    const command = new ShowFreezeHistoryCommandHandler(castTo<FreezeMonitorComponent>({ openHistory })).buildCommand();

    expect(command.id).toBe('show-freeze-history');
    expect(command.name).toBe('Show freeze history');
    expect(command.checkCallback?.(true)).toBe(true);
    command.checkCallback?.(false);
    expect(openHistory).toHaveBeenCalledOnce();
  });
});
