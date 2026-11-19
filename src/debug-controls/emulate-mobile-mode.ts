import type { App } from 'obsidian';

export class EmulateMobileMode {
  public constructor(private readonly app: App) {}

  public isEmulateMobileMode(): boolean {
    return activeDocument.body.hasClass('emulate-mobile');
  }

  public toggleEmulateMobileMode(isEnabled: boolean): void {
    this.app.emulateMobile(isEnabled);
  }
}
