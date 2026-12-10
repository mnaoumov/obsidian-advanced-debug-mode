import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

import type { FreezeMonitorComponent } from './freeze-monitor-component.ts';

export class ShowFreezeHistoryCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly freezeMonitorComponent: FreezeMonitorComponent) {
    super({
      icon: 'snowflake',
      id: 'show-freeze-history',
      name: 'Show freeze history'
    });
  }

  protected override execute(): void {
    this.freezeMonitorComponent.openHistory();
  }
}
