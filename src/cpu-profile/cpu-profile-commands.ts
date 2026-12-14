import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

import type { CpuProfileComponent } from './cpu-profile-component.ts';

export class RecordCpuProfileCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly cpuProfileComponent: CpuProfileComponent) {
    super({
      icon: 'cpu',
      id: 'record-cpu-profile',
      name: 'Record CPU profile'
    });
  }

  // Offered on the desktop app only, where the window has a debugger, and not while a recording runs.
  protected override canExecute(): boolean {
    return this.cpuProfileComponent.canRecord();
  }

  protected override async execute(): Promise<void> {
    await this.cpuProfileComponent.record();
  }
}

export class ShowLastCpuProfileCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly cpuProfileComponent: CpuProfileComponent) {
    super({
      icon: 'list-ordered',
      id: 'show-last-cpu-profile',
      name: 'Show the last CPU profile'
    });
  }

  protected override canExecute(): boolean {
    return this.cpuProfileComponent.getLastRecording() !== null;
  }

  protected override execute(): void {
    this.cpuProfileComponent.openLastRecording();
  }
}

export class StopCpuProfileCommandHandler extends GlobalCommandHandler {
  public constructor(private readonly cpuProfileComponent: CpuProfileComponent) {
    super({
      icon: 'square',
      id: 'stop-cpu-profile',
      name: 'Stop recording the CPU profile'
    });
  }

  protected override canExecute(): boolean {
    return this.cpuProfileComponent.isRecording();
  }

  protected override execute(): void {
    this.cpuProfileComponent.stop();
  }
}
