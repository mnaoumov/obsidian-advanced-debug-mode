import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { NativeDevToolsComponent } from './native-dev-tools-component.ts';

import { DevToolsPanel } from './native-dev-tools.ts';
import { OpenDevToolsOnPanelCommandHandler } from './open-dev-tools-on-panel-command.ts';

interface MockNativeDevTools {
  readonly isAvailable: ReturnType<typeof vi.fn>;
  readonly openDevTools: ReturnType<typeof vi.fn>;
}

function createNativeDevTools(isAvailable: boolean): MockNativeDevTools & NativeDevToolsComponent {
  return castTo<MockNativeDevTools & NativeDevToolsComponent>({
    isAvailable: vi.fn().mockReturnValue(isAvailable),
    openDevTools: vi.fn().mockResolvedValue(undefined)
  });
}

describe('OpenDevToolsOnPanelCommandHandler', () => {
  it('should name the command after the panel', () => {
    const command = new OpenDevToolsOnPanelCommandHandler(createNativeDevTools(true), DevToolsPanel.Performance).buildCommand();

    expect(command.id).toBe('open-dev-tools-on-performance');
    expect(command.name).toBe('Open DevTools on Performance');
  });

  it('should open DevTools on the panel in the active window', async () => {
    const nativeDevTools = createNativeDevTools(true);
    const command = new OpenDevToolsOnPanelCommandHandler(nativeDevTools, DevToolsPanel.Network).buildCommand();

    expect(command.checkCallback?.(true)).toBe(true);
    command.checkCallback?.(false);
    await vi.waitFor(() => {
      expect(nativeDevTools.openDevTools).toHaveBeenCalledWith(DevToolsPanel.Network, activeWindow);
    });
  });

  it('should not be offered where DevTools are not available', () => {
    const command = new OpenDevToolsOnPanelCommandHandler(createNativeDevTools(false), DevToolsPanel.Console).buildCommand();

    expect(command.checkCallback?.(true)).toBe(false);
  });
});
