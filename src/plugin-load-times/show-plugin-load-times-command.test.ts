import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { PluginLoadTimesComponent } from './plugin-load-times-component.ts';

import { ShowPluginLoadTimesCommandHandler } from './show-plugin-load-times-command.ts';

describe('ShowPluginLoadTimesCommandHandler', () => {
  it('should open the plugin load times report', () => {
    const openReport = vi.fn();
    const command = new ShowPluginLoadTimesCommandHandler(castTo<PluginLoadTimesComponent>({ openReport })).buildCommand();

    expect(command.id).toBe('show-plugin-load-times');
    expect(command.name).toBe('Show plugin load times');
    expect(command.checkCallback?.(true)).toBe(true);
    command.checkCallback?.(false);
    expect(openReport).toHaveBeenCalledOnce();
  });
});
