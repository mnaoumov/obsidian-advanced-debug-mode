import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

import type { LogsComponent } from './logs-component.ts';

export class OpenLogsFolderCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly logsComponent: LogsComponent) {
    super({
      icon: 'folder-open',
      id: 'open-logs-folder',
      name: 'Open logs folder'
    });
  }

  // Not offered on mobile, where no logs are written to disk.
  protected override canExecute(): boolean {
    return this.logsComponent.getFolder() !== null;
  }

  protected override async execute(): Promise<void> {
    await this.logsComponent.openFolder();
  }
}
