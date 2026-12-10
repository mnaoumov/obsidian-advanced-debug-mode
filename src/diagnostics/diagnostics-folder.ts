interface GetDiagnosticsFolderParams {
  // The `memoryDiagnosticsFolder` setting: an absolute path, or empty for the default.
  readonly configuredFolder: string;
  readonly joinPath: (...parts: string[]) => string;
  readonly systemTemporaryFolder: string;
  readonly vaultName: string;
}

const DIAGNOSTICS_FOLDER_NAME = 'obsidian-advanced-debug-mode';

/**
 * The folder for the memory trail, the heap snapshots, the startup history and the freeze trail.
 *
 * The default is under the system temp folder, not the vault or the plugin folder: a heap snapshot is gigabytes, and
 * the vault, `.obsidian` included, is often synced or under version control. One folder per vault keeps the histories
 * of two vaults apart.
 */
export function getDiagnosticsFolder(params: GetDiagnosticsFolderParams): string {
  return params.configuredFolder.trim() || params.joinPath(params.systemTemporaryFolder, DIAGNOSTICS_FOLDER_NAME, toSafeFolderName(params.vaultName));
}

function toSafeFolderName(name: string): string {
  return name.replaceAll(/[<>:"/\\|?*]/g, '_') || 'vault';
}
