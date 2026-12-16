import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

import type { StartupBisectComponent } from './startup-bisect-component.ts';

export class CancelStartupBisectCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly startupBisectComponent: StartupBisectComponent) {
    super({
      icon: 'x-circle',
      id: 'cancel-startup-bisect',
      name: 'Cancel startup bisect'
    });
  }

  protected override canExecute(): boolean {
    return this.startupBisectComponent.isRunning();
  }

  protected override async execute(): Promise<void> {
    await this.startupBisectComponent.cancel();
  }
}

export class ShowStartupBisectResultCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly startupBisectComponent: StartupBisectComponent) {
    super({
      icon: 'search-check',
      id: 'show-startup-bisect-result',
      name: 'Show startup bisect result'
    });
  }

  protected override canExecute(): boolean {
    return this.startupBisectComponent.getLastResult() !== null;
  }

  protected override execute(): void {
    this.startupBisectComponent.openLastResult();
  }
}

export class StartStartupBisectCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly startupBisectComponent: StartupBisectComponent) {
    super({
      icon: 'split',
      id: 'start-startup-bisect',
      name: 'Start startup bisect'
    });
  }

  protected override canExecute(): boolean {
    return !this.startupBisectComponent.isRunning();
  }

  protected override execute(): void {
    this.startupBisectComponent.openStartModal();
  }
}
