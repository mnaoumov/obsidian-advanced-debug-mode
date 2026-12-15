import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { FreezeMonitorComponent } from '../freeze-monitor/freeze-monitor-component.ts';
import type { FreezeProfilerComponent } from './freeze-profiler-component.ts';

import { ShowFreezeProfileCommandHandler } from './show-freeze-profile-command.ts';

describe('ShowFreezeProfileCommandHandler', () => {
  it('should open the details while the profiler runs, and be hidden otherwise', () => {
    const openDetails = vi.fn();
    let freezeProfiler: FreezeProfilerComponent | null = castTo<FreezeProfilerComponent>({ openDetails });
    const command = new ShowFreezeProfileCommandHandler(castTo<FreezeMonitorComponent>({ getFreezeProfiler: () => freezeProfiler })).buildCommand();

    expect(command.id).toBe('show-freeze-profile');
    expect(command.name).toBe('Show which plugins blocked the window');
    expect(command.checkCallback?.(true)).toBe(true);
    command.checkCallback?.(false);
    expect(openDetails).toHaveBeenCalledOnce();

    freezeProfiler = null;
    expect(command.checkCallback?.(true)).toBe(false);
  });
});
