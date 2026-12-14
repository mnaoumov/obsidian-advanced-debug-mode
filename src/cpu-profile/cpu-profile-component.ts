import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  App,
  Notice
} from 'obsidian';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { Platform } from 'obsidian';

import type { RendererDebugger } from '../diagnostics/renderer-debugger.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type { CpuProfile } from './cpu-profile.ts';

import { getDiagnosticsFolder } from '../diagnostics/diagnostics-folder.ts';
import { getWindowDebugger } from '../diagnostics/renderer-debugger.ts';
import { CpuProfileModal } from './cpu-profile-modal.ts';
import { getCpuProfileFileName } from './cpu-profile.ts';
import { recordCpuProfile } from './cpu-profiler.ts';

/**
 * The result of one recording.
 */
export interface CpuProfileRecording {
  // `null` when the profile could not be saved; the summary is still shown.
  readonly filePath: null | string;
  readonly profile: CpuProfile;
  readonly timestamp: number;
}

/**
 * Saves a recorded profile. Desktop only: mobile has no Node.js `fs`.
 */
export interface CpuProfileWriter {
  // Writes the profile and returns the path it was written to.
  readonly write: (fileName: string, profile: CpuProfile) => string;
}

interface CpuProfileComponentConstructorParams {
  readonly app: App;
  // The main window's debugger unless a test passes its own; `null` where there is none.
  readonly getDebugger?: () => null | RendererDebugger;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // Built from Node.js on desktop when left out; `null` saves nothing.
  readonly writer?: CpuProfileWriter | null;
}

const MILLISECONDS_PER_SECOND = 1000;

/**
 * Records a CPU profile of the renderer, saves it to the diagnostics folder and shows the CPU time per plugin.
 */
export class CpuProfileComponent extends ComponentEx {
  private abortController: AbortController | null = null;
  private readonly app: App;
  private readonly getDebugger: () => null | RendererDebugger;
  private lastRecording: CpuProfileRecording | null = null;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  private writer: CpuProfileWriter | null | undefined;

  public constructor(params: CpuProfileComponentConstructorParams) {
    super();
    this.app = params.app;
    this.getDebugger = params.getDebugger ?? ((): null | RendererDebugger => getWindowDebugger(window));
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.writer = params.writer;
  }

  public canRecord(): boolean {
    return !this.isRecording() && this.getDebugger() !== null;
  }

  public getLastRecording(): CpuProfileRecording | null {
    return this.lastRecording;
  }

  public getPluginName(pluginId: string): string {
    return this.app.plugins.manifests[pluginId]?.name ?? pluginId;
  }

  public isRecording(): boolean {
    return this.abortController !== null;
  }

  public override onunload(): void {
    this.stop();
  }

  public openLastRecording(): void {
    if (this.lastRecording) {
      new CpuProfileModal({ app: this.app, cpuProfileComponent: this, recording: this.lastRecording }).open();
    }
  }

  /**
   * Records for the configured duration, or until {@link stop}, then saves the profile and opens the summary.
   *
   * @returns The recording, or `null` when there is no debugger or a recording is already running.
   */
  public async record(): Promise<CpuProfileRecording | null> {
    const cdp = this.getDebugger();
    if (!cdp || this.isRecording()) {
      return null;
    }

    const abortController = new AbortController();
    this.abortController = abortController;
    const durationInSeconds = Math.max(1, this.pluginSettingsComponent.settings.cpuProfileDurationInSeconds);
    const notice = this.showRecordingNotice(durationInSeconds);
    const timestamp = Date.now();

    let profile: CpuProfile;
    try {
      profile = await recordCpuProfile({
        debugger: cdp,
        durationInMilliseconds: durationInSeconds * MILLISECONDS_PER_SECOND,
        signal: abortController.signal
      });
    } catch (error) {
      notice.hide();
      this.pluginNoticeComponent.showNotice('Could not record the CPU profile. See the console for details.');
      console.error('Could not record the CPU profile', { error });
      return null;
    } finally {
      this.abortController = null;
    }

    notice.hide();
    const recording: CpuProfileRecording = {
      filePath: this.save(timestamp, profile),
      profile,
      timestamp
    };
    this.lastRecording = recording;

    if (this._loaded) {
      this.openLastRecording();
    }
    return recording;
  }

  public stop(): void {
    this.abortController?.abort();
  }

  private createDesktopWriter(): CpuProfileWriter | null {
    if (!Platform.isDesktop) {
      return null;
    }

    // The Node.js built-ins are loaded here, behind the desktop guard, so that no module reaches them through a static import.
    // They take `require()`, not `import()`: esbuild leaves a dynamic `import()` of an external module native, and the renderer cannot resolve a `node:` URL.
    /* eslint-disable import-x/no-nodejs-modules, @typescript-eslint/no-require-imports, unicorn/prefer-module -- Guarded by Platform.isDesktop, which import-x cannot see and obsidianmd/no-nodejs-modules does; `require()` is the form that loads in the bundle. */
    const fs = require('node:fs') as typeof import('node:fs');
    const os = require('node:os') as typeof import('node:os');
    const path = require('node:path') as typeof import('node:path');
    /* eslint-enable import-x/no-nodejs-modules, @typescript-eslint/no-require-imports, unicorn/prefer-module -- Back on after the desktop-guarded loads. */
    const { app, pluginSettingsComponent } = this;
    return {
      write(fileName: string, profile: CpuProfile): string {
        const folder = getDiagnosticsFolder({
          configuredFolder: pluginSettingsComponent.settings.memoryDiagnosticsFolder,
          joinPath: path.join,
          systemTemporaryFolder: os.tmpdir(),
          vaultName: app.vault.getName()
        });
        fs.mkdirSync(folder, { recursive: true });
        const filePath = path.join(folder, fileName);
        fs.writeFileSync(filePath, JSON.stringify(profile));
        return filePath;
      }
    };
  }

  private getWriter(): CpuProfileWriter | null {
    // `undefined` is "not built yet"; `null` is "save nothing", which a test or mobile sets.
    if (this.writer === undefined) {
      this.writer = this.createDesktopWriter();
    }
    return this.writer;
  }

  private save(timestamp: number, profile: CpuProfile): null | string {
    const writer = this.getWriter();
    if (!writer) {
      return null;
    }

    try {
      return writer.write(getCpuProfileFileName(timestamp), profile);
    } catch (error) {
      console.error('Could not save the CPU profile', { error });
      return null;
    }
  }

  private showRecordingNotice(durationInSeconds: number): Notice {
    return this.pluginNoticeComponent.showNotice(
      createFragment((f) => {
        f.appendText(`Recording a CPU profile for ${String(durationInSeconds)} s. Do what is slow now.`);
        f.createEl('br');
        f.createEl('button', { text: 'Stop now' }, (button) => {
          button.addEventListener('click', () => {
            this.stop();
          });
        });
      }),
      {
        // Kept up for the whole recording, which outlasts a default notice; it is hidden when the recording ends.
        isPermanent: true
      }
    );
  }
}
