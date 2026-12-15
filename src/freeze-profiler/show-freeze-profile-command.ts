import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

import type { FreezeMonitorComponent } from '../freeze-monitor/freeze-monitor-component.ts';

export class ShowFreezeProfileCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly freezeMonitorComponent: FreezeMonitorComponent) {
    super({
      icon: 'gauge',
      id: 'show-freeze-profile',
      name: 'Show which plugins blocked the window'
    });
  }

  // Offered only while the freeze profiler runs.
  protected override canExecute(): boolean {
    return this.freezeMonitorComponent.getFreezeProfiler() !== null;
  }

  protected override execute(): void {
    this.freezeMonitorComponent.getFreezeProfiler()?.openDetails();
  }
}
