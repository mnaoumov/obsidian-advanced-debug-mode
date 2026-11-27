import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

import type { PluginLoadTimesComponent } from './plugin-load-times-component.ts';

export class ShowPluginLoadTimesCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly pluginLoadTimesComponent: PluginLoadTimesComponent) {
    super({
      icon: 'timer',
      id: 'show-plugin-load-times',
      name: 'Show plugin load times'
    });
  }

  protected override execute(): void {
    this.pluginLoadTimesComponent.openReport();
  }
}
