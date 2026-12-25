import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { waitForAllAsyncOperations } from '@mnaoumov/typescript-test-toolkit/async-operation-tracking';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { LogsComponent } from './logs-component.ts';

import { OpenLogsFolderCommandHandler } from './open-logs-folder-command.ts';

describe('OpenLogsFolderCommandHandler', () => {
  it('should open the logs folder', async () => {
    const openFolder = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const command = new OpenLogsFolderCommandHandler(castTo<LogsComponent>({ getFolder: () => '/logs', openFolder })).buildCommand();
    expect(command.id).toBe('open-logs-folder');
    expect(command.name).toBe('Open logs folder');

    const isChecking = false;
    expect(command.checkCallback?.(isChecking)).toBe(true);
    await waitForAllAsyncOperations();
    expect(openFolder).toHaveBeenCalledOnce();
  });

  it('should not be offered where there is no logs folder', () => {
    const command = new OpenLogsFolderCommandHandler(castTo<LogsComponent>({ getFolder: () => null })).buildCommand();
    const isChecking = true;
    expect(command.checkCallback?.(isChecking)).toBe(false);
  });
});
