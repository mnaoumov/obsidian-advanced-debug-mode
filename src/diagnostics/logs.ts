// Where the logs go, which of the files there the plugin wrote by itself, and which of those are due for deletion.

import { BYTES_IN_MEGABYTE } from '../memory/memory-monitor.ts';

/**
 * The subfolders of the logs folder, one per kind of log.
 */
export enum LogSubfolder {
  CpuProfiles = 'cpu-profiles',
  Freezes = 'freezes',
  Memory = 'memory',
  Reports = 'reports',
  Startup = 'startup'
}

/**
 * How the limits treat a log the plugin wrote by itself.
 */
enum LogRetention {
  AgeAndSize = 'AgeAndSize',
  // Deleted by age only: a heap snapshot can be gigabytes, so counting it would delete every other log at once.
  AgeOnly = 'AgeOnly',
  // A trail or its one backup: rotated by its own size limit, so it counts toward the total but is never picked for deletion.
  Rotated = 'Rotated'
}

/**
 * A log on disk that the plugin wrote by itself.
 */
export interface LogFile {
  readonly filePath: string;
  // Milliseconds since the epoch.
  readonly modifiedTimestamp: number;
  readonly retention: LogRetention;
  readonly sizeInBytes: number;
}

/**
 * The limits on the logs folder.
 */
export interface LogLimits {
  readonly maxAgeInDays: number;
  readonly maxSizeInMegabytes: number;
  // Milliseconds since the epoch.
  readonly now: number;
}

/**
 * The part of `node:fs` that appending to a trail uses.
 */
export type TrailFs = Pick<typeof import('node:fs'), 'appendFileSync' | 'renameSync' | 'statSync'>;

interface AppendToTrailParams {
  readonly filePath: string;
  readonly fs: TrailFs;
  readonly line: string;
  readonly maxSizeInMegabytes: number;
}

interface AutomaticLogRule {
  readonly pattern: RegExp;
  readonly retention: LogRetention;
  readonly subfolder: LogSubfolder;
}

interface GetLogsFolderParams {
  readonly joinPath: (...parts: string[]) => string;
  readonly systemTemporaryFolder: string;
  readonly vaultId: string;
  readonly vaultName: string;
}

/**
 * Every subfolder of the logs folder.
 */
export const LOG_SUBFOLDERS: readonly LogSubfolder[] = [
  LogSubfolder.CpuProfiles,
  LogSubfolder.Freezes,
  LogSubfolder.Memory,
  LogSubfolder.Reports,
  LogSubfolder.Startup
];

const LOGS_FOLDER_NAME = 'obsidian-advanced-debug-mode';
const TRAIL_BACKUP_SUFFIX = '.1';
const MILLISECONDS_IN_DAY = 86_400_000;

// The names the plugin gives the files it writes by itself. A file with any other name is not touched, nor is one the
// user asked for: a CPU profile, or a heap snapshot or allocation profile written by a command (`-manual`).
const AUTOMATIC_LOG_RULES: readonly AutomaticLogRule[] = [
  { pattern: /^freeze-trail\.jsonl(?:\.1)?$/, retention: LogRetention.Rotated, subfolder: LogSubfolder.Freezes },
  { pattern: /^freeze-profile-\d{4}-\d{2}-\d{2}T[\d.-]+Z\.cpuprofile$/, retention: LogRetention.AgeAndSize, subfolder: LogSubfolder.Freezes },
  { pattern: /^stall-\d{4}-\d{2}-\d{2}T[\d.-]+Z\.json$/, retention: LogRetention.AgeAndSize, subfolder: LogSubfolder.Freezes },
  { pattern: /^memory-trail\.jsonl(?:\.1)?$/, retention: LogRetention.Rotated, subfolder: LogSubfolder.Memory },
  { pattern: /^allocations-\d{4}-\d{2}-\d{2}T[\d.-]+Z-(?:critical|warning)\.heapprofile$/, retention: LogRetention.AgeAndSize, subfolder: LogSubfolder.Memory },
  { pattern: /^heap-\d{4}-\d{2}-\d{2}T[\d.-]+Z-critical\.heapsnapshot$/, retention: LogRetention.AgeOnly, subfolder: LogSubfolder.Memory },
  { pattern: /^freeze-report-\d{4}-\d{2}-\d{2}T[\d.-]+Z\.md$/, retention: LogRetention.AgeAndSize, subfolder: LogSubfolder.Reports },
  { pattern: /^startup-history\.jsonl(?:\.1)?$/, retention: LogRetention.Rotated, subfolder: LogSubfolder.Startup }
];

/**
 * Appends a line to a trail. A trail over its limit is renamed to its one backup first and started again.
 *
 * Synchronous on purpose: a renderer that dies right after this line still leaves it on disk.
 *
 * @param params - The parameters.
 */
export function appendToTrail(params: AppendToTrailParams): void {
  const size = params.fs.statSync(params.filePath, { throwIfNoEntry: false })?.size ?? 0;
  if (size > params.maxSizeInMegabytes * BYTES_IN_MEGABYTE) {
    params.fs.renameSync(params.filePath, getTrailBackupPath(params.filePath));
  }
  params.fs.appendFileSync(params.filePath, params.line);
}

/**
 * How the limits treat a file, or `null` for one the plugin did not write by itself.
 *
 * @param subfolder - The subfolder the file is in.
 * @param fileName - The file's name.
 * @returns The retention, or `null`.
 */
export function getLogRetention(subfolder: LogSubfolder, fileName: string): LogRetention | null {
  return AUTOMATIC_LOG_RULES.find((rule) => rule.subfolder === subfolder && rule.pattern.test(fileName))?.retention ?? null;
}

/**
 * The folder of a vault's logs.
 *
 * It is under the system temp folder, not the vault or the plugin folder: the logs grow by megabytes a day, a heap
 * snapshot is gigabytes, and the vault, `.obsidian` included, is often synced or under version control. The vault id
 * keeps two vaults of one name apart, and the name keeps the folder readable.
 *
 * @param params - The parameters.
 * @returns The path.
 */
export function getLogsFolder(params: GetLogsFolderParams): string {
  return params.joinPath(params.systemTemporaryFolder, LOGS_FOLDER_NAME, `${toSafeFolderName(params.vaultName)}-${toSafeFolderName(params.vaultId)}`);
}

export function getTrailBackupPath(filePath: string): string {
  return `${filePath}${TRAIL_BACKUP_SUFFIX}`;
}

/**
 * Picks the logs to delete: first the ones over the age limit, then the oldest ones until the rest fit the size limit.
 *
 * @param files - The logs the plugin wrote by itself.
 * @param limits - The limits.
 * @returns The logs to delete.
 */
export function selectLogsToDelete(files: readonly LogFile[], limits: LogLimits): LogFile[] {
  const oldestTimestamp = limits.now - limits.maxAgeInDays * MILLISECONDS_IN_DAY;
  const maxSizeInBytes = limits.maxSizeInMegabytes * BYTES_IN_MEGABYTE;
  const filesToDelete = files.filter((file) => file.retention !== LogRetention.Rotated && file.modifiedTimestamp < oldestTimestamp);

  const countedFiles = files.filter((file) => file.retention !== LogRetention.AgeOnly && !filesToDelete.includes(file));
  let sizeInBytes = countedFiles.reduce((sum, file) => sum + file.sizeInBytes, 0);
  const candidates = countedFiles
    .filter((file) => file.retention === LogRetention.AgeAndSize)
    .sort((a, b) => a.modifiedTimestamp - b.modifiedTimestamp);
  for (const file of candidates) {
    if (sizeInBytes <= maxSizeInBytes) {
      break;
    }
    filesToDelete.push(file);
    sizeInBytes -= file.sizeInBytes;
  }
  return filesToDelete;
}

function toSafeFolderName(name: string): string {
  return name.replaceAll(/[<>:"/\\|?*]/g, '_') || 'vault';
}
