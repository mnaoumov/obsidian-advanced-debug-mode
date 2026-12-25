import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evalInObsidian } from 'obsidian-integration-testing';

import { getLogsFolder } from '../diagnostics/logs.ts';

/**
 * Finds the logs folder of the vault the integration tests run in, and empties it. The harness's Obsidian runs on this
 * machine, so its temp folder is this process's.
 *
 * @returns The path.
 */
export async function prepareLogsFolder(): Promise<string> {
  const vault = await evalInObsidian({
    callback: ({ app }) => ({ id: app.appId, name: app.vault.getName() })
  });
  const folder = getLogsFolder({ joinPath: join, systemTemporaryFolder: tmpdir(), vaultId: vault.id, vaultName: vault.name });
  rmSync(folder, { force: true, recursive: true });
  return folder;
}
