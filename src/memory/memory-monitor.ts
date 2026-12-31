// Pure helpers of the memory troubleshooting feature. Nothing here touches Node.js or the DOM, so all of it runs in the
// unit tests as it runs in the app.

const BYTES_IN_KILOBYTE = 1024;
export const BYTES_IN_MEGABYTE = BYTES_IN_KILOBYTE * BYTES_IN_KILOBYTE;
const BYTES_IN_GIGABYTE = BYTES_IN_MEGABYTE * BYTES_IN_KILOBYTE;
const PERCENT = 100;

/**
 * The memory trail's file name in the logs folder. The stall watchdog appends to it too.
 */
export const MEMORY_TRAIL_FILE_NAME = 'memory-trail.jsonl';

// What a heap snapshot costs, measured in Obsidian 1.16.2 (V8 15.6). V8 builds the graph in native memory, not in the heap
// it describes, so the share of the heap limit says nothing about it.
//
// V8 first lists every object of the heap in one hash table. Past 53.7 million objects the table grows to a single 3 GB
// allocation, which Chromium refuses by ending the renderer. The objects cannot be counted beforehand; at 20 bytes each,
// the smallest measured, that many fill 1 GB.
const SNAPSHOT_MAX_HEAP_IN_BYTES = BYTES_IN_GIGABYTE;
// The graph took 14 to 16 times the heap for a vault-like heap, and 20 times for one of tiny objects. Each internalized
// string, such as a path used as a key, takes 4 KB more, which the margin covers for half a million of them.
const SNAPSHOT_MEMORY_FACTOR = 20;
const SNAPSHOT_MEMORY_MARGIN_IN_GIGABYTES = 2;
const SNAPSHOT_MEMORY_MARGIN_IN_BYTES = SNAPSHOT_MEMORY_MARGIN_IN_GIGABYTES * BYTES_IN_GIGABYTE;
// The file was 3 to 6 times the heap. The margin keeps the disk usable afterwards.
const SNAPSHOT_SIZE_FACTOR = 6;
const SNAPSHOT_FREE_SPACE_MARGIN_IN_MEGABYTES = 512;
const SNAPSHOT_FREE_SPACE_MARGIN_IN_BYTES = SNAPSHOT_FREE_SPACE_MARGIN_IN_MEGABYTES * BYTES_IN_MEGABYTE;

export enum MemoryLevel {
  Critical = 'Critical',
  Normal = 'Normal',
  Warning = 'Warning'
}

export interface MemorySample {
  // The last command palette command: whether it still runs, or how long ago it ended and how long it ran.
  readonly activity: string;
  readonly externalBytes: number;
  readonly heapLimitBytes: number;
  readonly residentSetSizeBytes: number;
  readonly timestamp: number;
  readonly totalHeapBytes: number;
  readonly usedHeapBytes: number;
  // What the vault went through since the previous sample, whoever drove it: a command, a sync or `obsidian eval`.
  readonly vaultEvents: VaultEventCounts;
}

// Counts of vault and metadata cache events over one sample interval.
export interface VaultEventCounts {
  readonly create: number;
  readonly delete: number;
  readonly metadataChanged: number;
  readonly modify: number;
  readonly rename: number;
}

interface MemoryThresholds {
  readonly criticalThresholdInPercent: number;
  readonly warningThresholdInPercent: number;
}

interface SnapshotCost {
  readonly freeDiskBytes: number;
  // `null` where the system does not say how much memory a process can still get.
  readonly freeMemoryBytes: null | number;
  // The used heap right after a collection. The snapshot holds no garbage, so an uncollected heap only overstates it.
  readonly liveHeapBytes: number;
}

// A fixed-size ring of the latest samples, kept in memory for the history view and the growth rate. The trail file is
// what survives a crash; this only spares a read of it.
export class MemoryHistory {
  private readonly samples: MemorySample[] = [];

  public constructor(private readonly capacity: number) {}

  public add(sample: MemorySample): void {
    this.samples.push(sample);
    if (this.samples.length > this.capacity) {
      this.samples.shift();
    }
  }

  public getSamples(): readonly MemorySample[] {
    return [...this.samples];
  }
}

export function createEmptyVaultEventCounts(): VaultEventCounts {
  return { create: 0, delete: 0, metadataChanged: 0, modify: 0, rename: 0 };
}

export function formatBytes(bytes: number): string {
  if (bytes >= BYTES_IN_GIGABYTE) {
    const GIGABYTE_DIGITS = 2;
    return `${(bytes / BYTES_IN_GIGABYTE).toFixed(GIGABYTE_DIGITS)} GB`;
  }

  return bytes >= BYTES_IN_MEGABYTE ? `${(bytes / BYTES_IN_MEGABYTE).toFixed(0)} MB` : `${(bytes / BYTES_IN_KILOBYTE).toFixed(0)} KB`;
}

export function formatStatusBarText(sample: MemorySample): string {
  return `Heap ${formatBytes(sample.usedHeapBytes)} / ${formatBytes(sample.heapLimitBytes)} (${getHeapUsageInPercent(sample).toFixed(0)}%)`;
}

// One JSON object per line, so a trail cut short by a crash still parses up to its last whole line.
export function formatTrailLine(sample: MemorySample, $event?: string): string {
  return `${
    JSON.stringify({
      /* eslint-disable perfectionist/sort-objects -- The time and the event lead, so the file reads as a log. */
      time: new Date(sample.timestamp).toISOString(),
      event: $event,
      activity: sample.activity,
      externalBytes: sample.externalBytes,
      heapLimitBytes: sample.heapLimitBytes,
      residentSetSizeBytes: sample.residentSetSizeBytes,
      totalHeapBytes: sample.totalHeapBytes,
      usedHeapBytes: sample.usedHeapBytes,
      usedPercent: Number(getHeapUsageInPercent(sample).toFixed(1)),
      vaultEvents: sample.vaultEvents
      /* eslint-enable perfectionist/sort-objects -- The time and the event lead, so the file reads as a log. */
    })
  }\n`;
}

// The events that happened in one interval, such as `delete 250, rename 40`, or `''` when none did.
export function formatVaultEventCounts(counts: VaultEventCounts): string {
  const parts: [string, number][] = [
    ['create', counts.create],
    ['modify', counts.modify],
    ['delete', counts.delete],
    ['rename', counts.rename],
    ['metadata changed', counts.metadataChanged]
  ];
  return parts.filter(([, count]) => count > 0).map(([name, count]) => `${name} ${String(count)}`).join(', ');
}

export function getAllocationProfileFileName(timestamp: number, reason: string): string {
  return `allocations-${getFileNameStamp(timestamp)}-${reason}.heapprofile`;
}

// `gc` is on the global only when V8 runs with `--expose-gc`, which Obsidian takes as `--js-flags=--expose-gc`.
export function getExposedGc(): (() => void) | null {
  const gc: unknown = Reflect.get(window, 'gc');
  return typeof gc === 'function' ? gc as () => void : null;
}

// The heap growth over the samples given, in bytes per minute, or `null` when they do not span any time.
export function getHeapGrowthPerMinute(samples: readonly MemorySample[]): null | number {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || last.timestamp <= first.timestamp) {
    return null;
  }

  const MILLISECONDS_IN_MINUTE = 60_000;
  return (last.usedHeapBytes - first.usedHeapBytes) / ((last.timestamp - first.timestamp) / MILLISECONDS_IN_MINUTE);
}

export function getHeapSnapshotFileName(timestamp: number, reason: string): string {
  return `heap-${getFileNameStamp(timestamp)}-${reason}.heapsnapshot`;
}

export function getHeapUsageInPercent(sample: MemorySample): number {
  return sample.heapLimitBytes <= 0 ? 0 : sample.usedHeapBytes / sample.heapLimitBytes * PERCENT;
}

export function getMemoryLevel(sample: MemorySample, thresholds: MemoryThresholds): MemoryLevel {
  const usage = getHeapUsageInPercent(sample);
  if (usage >= thresholds.criticalThresholdInPercent) {
    return MemoryLevel.Critical;
  }

  if (usage >= thresholds.warningThresholdInPercent) {
    return MemoryLevel.Warning;
  }

  return MemoryLevel.Normal;
}

/**
 * Says why a heap snapshot must not be taken: writing one that does not fit ends the renderer, and leaves an empty file.
 *
 * @param cost - The live heap, and what the machine has left.
 * @returns The reason, as the end of a sentence, or `null` when the snapshot fits.
 */
export function getSnapshotRefusal(cost: SnapshotCost): null | string {
  const { freeDiskBytes, freeMemoryBytes, liveHeapBytes } = cost;
  const heap = formatBytes(liveHeapBytes);
  if (liveHeapBytes > SNAPSHOT_MAX_HEAP_IN_BYTES) {
    return `the heap holds ${heap}, and a snapshot of more than ${formatBytes(SNAPSHOT_MAX_HEAP_IN_BYTES)} can crash Obsidian`;
  }

  const neededMemoryBytes = liveHeapBytes * SNAPSHOT_MEMORY_FACTOR + SNAPSHOT_MEMORY_MARGIN_IN_BYTES;
  if (freeMemoryBytes !== null && freeMemoryBytes < neededMemoryBytes) {
    return `a snapshot of ${heap} of heap can take ${formatBytes(neededMemoryBytes)} of memory, and ${formatBytes(freeMemoryBytes)} is free`;
  }

  const neededDiskBytes = liveHeapBytes * SNAPSHOT_SIZE_FACTOR + SNAPSHOT_FREE_SPACE_MARGIN_IN_BYTES;
  return freeDiskBytes < neededDiskBytes
    ? `a snapshot of ${heap} of heap can take ${formatBytes(neededDiskBytes)} on the disk, and ${formatBytes(freeDiskBytes)} is free`
    : null;
}

export function isValidPositiveNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function isValidThreshold(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= PERCENT;
}

function getFileNameStamp(timestamp: number): string {
  return new Date(timestamp).toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z');
}
