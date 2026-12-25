import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { InteropElectronModule } from '@obsidian-typings/obsidian-public-latest';
import type { App } from 'obsidian';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { confirm } from '@mnaoumov/obsidian-lib/modals/confirm';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { Platform } from 'obsidian';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  LogFile,
  LogSubfolder
} from './logs.ts';

import { formatBytes } from '../memory/memory-monitor.ts';
import {
  appendToTrail,
  getLogRetention,
  getLogsFolder,
  getTrailBackupPath,
  LOG_SUBFOLDERS,
  selectLogsToDelete
} from './logs.ts';

interface LogsComponentConstructorParams {
  readonly app: App;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
  // `os.tmpdir()` unless a test passes its own.
  readonly systemTemporaryFolder?: string;
}

interface NodeModules {
  readonly fs: typeof import('node:fs');
  readonly os: typeof import('node:os');
  readonly path: typeof import('node:path');
}

const CLEAN_UP_INTERVAL_IN_MILLISECONDS = 3_600_000;

/**
 * The logs on disk: one fixed folder per vault under the system temp folder, with a subfolder per kind. Desktop only:
 * mobile has no Node.js, so there every path is `null` and nothing is written.
 *
 * It keeps the folder within the limits of the settings, at layout ready and every hour, and deletes only files the
 * plugin wrote by itself. Whether to write a log at all (`shouldKeepLogs`) is the caller's to check, because what the
 * user asked for by a command is always written.
 */
export class LogsComponent extends ComponentEx {
  private readonly app: App;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  private readonly systemTemporaryFolder: null | string;

  public constructor(params: LogsComponentConstructorParams) {
    super();
    this.app = params.app;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.systemTemporaryFolder = params.systemTemporaryFolder ?? null;
  }

  /**
   * Appends a line to a trail, rotating it at the size limit of the settings. Throws when it cannot be written.
   *
   * @param subfolder - The subfolder.
   * @param fileName - The trail's file name.
   * @param line - The line, with its line break.
   */
  public append(subfolder: LogSubfolder, fileName: string, line: string): void {
    const node = this.getNodeModules();
    if (!node) {
      return;
    }

    appendToTrail({
      filePath: this.prepareFilePath(node, subfolder, fileName),
      fs: node.fs,
      line,
      maxSizeInMegabytes: this.pluginSettingsComponent.settings.trailMaxSizeInMegabytes
    });
  }

  /**
   * Deletes the logs over the limits of the settings.
   */
  public async cleanUp(): Promise<void> {
    const settings = this.pluginSettingsComponent.settings;
    await this.deleteFiles(selectLogsToDelete(await this.getAutomaticLogs(), {
      maxAgeInDays: settings.logsMaxAgeInDays,
      maxSizeInMegabytes: settings.logsMaxSizeInMegabytes,
      now: Date.now()
    }));
  }

  /**
   * The path of a file, whether it exists or not.
   *
   * @param subfolder - The subfolder.
   * @param fileName - The file name.
   * @returns The path, or `null` off the desktop app.
   */
  public getFilePath(subfolder: LogSubfolder, fileName: string): null | string {
    const node = this.getNodeModules();
    return node ? node.path.join(this.getRootFolder(node), subfolder, fileName) : null;
  }

  /**
   * The vault's logs folder, whether it exists or not.
   *
   * @returns The path, or `null` off the desktop app.
   */
  public getFolder(): null | string {
    const node = this.getNodeModules();
    return node ? this.getRootFolder(node) : null;
  }

  /**
   * Offers to delete the logs the plugin wrote by itself, for when the user turned them off. Asks nothing when there are none.
   */
  public async offerToDeleteLogs(): Promise<void> {
    const files = await this.getAutomaticLogs();
    if (files.length === 0) {
      return;
    }

    const size = formatBytes(files.reduce((sum, file) => sum + file.sizeInBytes, 0));
    const shouldDelete = await confirm({
      app: this.app,
      cancelButtonText: 'Keep them',
      message: `No more logs are written. The logs folder still holds ${String(files.length)} earlier log file(s), ${size}. Delete them? The CPU profiles, heap snapshots and allocation profiles you asked for by a command stay.`,
      okButtonText: 'Delete them',
      title: 'Delete the kept logs?'
    });
    if (shouldDelete) {
      // Listed again: more may have been written, or cleaned up, while the question was open.
      await this.deleteFiles(await this.getAutomaticLogs());
    }
  }

  public override onload(): void {
    if (!Platform.isDesktop) {
      return;
    }

    this.app.workspace.onLayoutReady(() => {
      this.invokeCleanUp();
    });
    this.registerInterval(window.setInterval(() => {
      this.invokeCleanUp();
    }, CLEAN_UP_INTERVAL_IN_MILLISECONDS));
  }

  /**
   * Opens a file in the app the system opens it with.
   *
   * @param filePath - The path.
   */
  public async openFile(filePath: string): Promise<void> {
    await this.openPath(filePath);
  }

  /**
   * Opens the vault's logs folder in the system's file manager, creating it when it is not there yet.
   */
  public async openFolder(): Promise<void> {
    const node = this.getNodeModules();
    if (!node) {
      return;
    }

    const folder = this.getRootFolder(node);
    await node.fs.promises.mkdir(folder, { recursive: true });
    await this.openPath(folder);
  }

  /**
   * Reads a whole trail, its backup first.
   *
   * @param subfolder - The subfolder.
   * @param fileName - The trail's file name.
   * @returns The text, empty when there is none.
   */
  public readTrail(subfolder: LogSubfolder, fileName: string): string {
    const node = this.getNodeModules();
    if (!node) {
      return '';
    }

    const filePath = node.path.join(this.getRootFolder(node), subfolder, fileName);
    return [getTrailBackupPath(filePath), filePath]
      .map((path) => node.fs.existsSync(path) ? node.fs.readFileSync(path, 'utf-8') : '')
      .join('');
  }

  /**
   * Writes a file, over the one of that name. Throws when it cannot be written.
   *
   * @param subfolder - The subfolder.
   * @param fileName - The file name.
   * @param content - The text.
   * @returns The path, or `null` off the desktop app.
   */
  public write(subfolder: LogSubfolder, fileName: string, content: string): null | string {
    const node = this.getNodeModules();
    if (!node) {
      return null;
    }

    const filePath = this.prepareFilePath(node, subfolder, fileName);
    node.fs.writeFileSync(filePath, content);
    return filePath;
  }

  private async deleteFiles(files: readonly LogFile[]): Promise<void> {
    const node = this.getNodeModules();
    if (!node) {
      return;
    }

    for (const file of files) {
      try {
        await node.fs.promises.rm(file.filePath, { force: true });
      } catch (error) {
        console.error('Could not delete a log', { error, filePath: file.filePath });
      }
    }
  }

  private async getAutomaticLogs(): Promise<LogFile[]> {
    const node = this.getNodeModules();
    if (!node) {
      return [];
    }

    const files: LogFile[] = [];
    for (const subfolder of LOG_SUBFOLDERS) {
      const folder = node.path.join(this.getRootFolder(node), subfolder);
      if (!node.fs.existsSync(folder)) {
        continue;
      }

      for (const fileName of await node.fs.promises.readdir(folder)) {
        const retention = getLogRetention(subfolder, fileName);
        if (!retention) {
          continue;
        }

        const filePath = node.path.join(folder, fileName);
        const stats = node.fs.statSync(filePath, { throwIfNoEntry: false });
        // Skipped when it was deleted since the listing.
        if (stats) {
          files.push({ filePath, modifiedTimestamp: stats.mtimeMs, retention, sizeInBytes: stats.size });
        }
      }
    }
    return files;
  }

  // The desktop guard is the first statement on purpose: the community directory's review accepts an early return only at the start of the function.
  private getNodeModules(): NodeModules | null {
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
    return { fs, os, path };
  }

  private getRootFolder(node: NodeModules): string {
    return getLogsFolder({
      joinPath: node.path.join,
      systemTemporaryFolder: this.systemTemporaryFolder ?? node.os.tmpdir(),
      vaultId: this.app.appId,
      vaultName: this.app.vault.getName()
    });
  }

  private invokeCleanUp(): void {
    if (this._loaded) {
      invokeAsyncSafely(() => this.cleanUp());
    }
  }

  private async openPath(path: string): Promise<void> {
    // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Obsidian sets `electron` on the main window too, and the shell is the same in each.
    const electron = window.electron as Partial<InteropElectronModule> | undefined;
    // `openPath` resolves with the reason when it fails, and with an empty string when it does not.
    const errorMessage = electron?.remote ? await electron.remote.shell.openPath(path) : 'the desktop shell is not available';
    if (errorMessage) {
      this.pluginNoticeComponent.showNotice(`Could not open ${path}: ${errorMessage}`);
    }
  }

  // Made before every write: the temp folder is the system's to clean, so the folder can disappear while the app runs.
  private prepareFilePath(node: NodeModules, subfolder: LogSubfolder, fileName: string): string {
    const folder = node.path.join(this.getRootFolder(node), subfolder);
    node.fs.mkdirSync(folder, { recursive: true });
    return node.path.join(folder, fileName);
  }
}
