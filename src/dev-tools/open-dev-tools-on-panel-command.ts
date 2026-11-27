import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

import type { NativeDevToolsComponent } from './native-dev-tools-component.ts';
import type { DevToolsPanel } from './native-dev-tools.ts';

export class OpenDevToolsOnPanelCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly nativeDevToolsComponent: NativeDevToolsComponent, private readonly panel: DevToolsPanel) {
    super({
      icon: 'square-terminal',
      id: `open-dev-tools-on-${panel.toLowerCase()}`,
      name: `Open DevTools on ${panel}`
    });
  }

  // Not on mobile, where the toggle dev tools button command shows `eruda` instead.
  protected override canExecute(): boolean {
    return this.nativeDevToolsComponent.isAvailable();
  }

  protected override async execute(): Promise<void> {
    await this.nativeDevToolsComponent.openDevTools(this.panel, activeWindow);
  }
}
