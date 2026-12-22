// Pure helpers that turn analyzed segments into what the user sees: the blocked time per culprit over the last
// minute, whether to show a notice, and the texts of the notice, the trail line and the copied report.

import type {
  FreezeCulprit,
  FreezeCulpritShare,
  FreezeRunCredit,
  FreezeSegmentAnalysis
} from './freeze-profile.ts';

import {
  getFreezeCulpritKey,
  getShareTime
} from './freeze-profile.ts';

/**
 * One culprit's blocked time over the window.
 */
export interface BlockedTimeTotal {
  readonly culprit: FreezeCulprit;
  readonly timeInMilliseconds: number;
}

/**
 * The blocked time over the window, in all and per culprit.
 */
export interface BlockedTimeTotals {
  readonly blockedTimeInMilliseconds: number;
  // Highest first.
  readonly culprits: readonly BlockedTimeTotal[];
}

/**
 * One segment of the rolling profile that held freezes.
 */
export interface FreezeProfileRecord {
  // The last command and how long before the segment ended it ran.
  readonly activity: string;
  readonly analysis: FreezeSegmentAnalysis;
  // The time the window spent on the profiler's own work for this segment: starting, stopping, handing over, analyzing
  // and saving it. The sampling is not in it.
  readonly ownTimeInMilliseconds: number;
  // `null` when it was not saved, to spare the disk.
  readonly profileFilePath: null | string;
  // When the segment started, in milliseconds since the epoch.
  readonly timestamp: number;
  // The time before this segment that no segment holds.
  readonly unrecordedGapInMilliseconds: number;
  // How long the profiler waited for the window to finish other code. It costs nothing.
  readonly waitInMilliseconds: number;
}

interface BlockedNoticeEntry {
  readonly count: number;
  readonly firstTimestamp: number;
  readonly lastTimestamp: number;
  readonly total: BlockedTimeTotal;
}

type GetPluginName = (pluginId: string) => null | string;

interface WindowEntry {
  readonly credits: readonly FreezeRunCredit[];
  readonly durationInMilliseconds: number;
  readonly timestamp: number;
}

// More culprits than this are counted in one last line, so the notice stays small.
const MAX_NOTICE_CULPRITS = 5;
const MILLISECONDS_IN_SECOND = 1000;
const PERCENT = 100;
// The trail keeps durations to a tenth of a millisecond.
const ROUNDING_FACTOR = 10;

/**
 * What the one open notice says: a line per culprit, so blocking that goes on while nobody is there adds to the notice
 * instead of stacking new ones.
 */
export class BlockedNoticeLog {
  // In the order of the latest time, oldest first.
  private readonly entries = new Map<string, BlockedNoticeEntry>();

  /**
   * Adds a culprit, or counts it again.
   *
   * @param total - The culprit and how long it blocked the window.
   * @param now - The current time, in milliseconds since the epoch.
   */
  public add(total: BlockedTimeTotal, now: number): void {
    const key = getFreezeCulpritKey(total.culprit);
    const previous = this.entries.get(key);
    this.entries.delete(key);
    this.entries.set(key, {
      count: (previous?.count ?? 0) + 1,
      firstTimestamp: previous?.firstTimestamp ?? now,
      lastTimestamp: now,
      total
    });
  }

  /**
   * The lines of the notice, the latest culprit first.
   *
   * @param windowInMilliseconds - The window.
   * @param getPluginName - Gives a plugin id its name.
   * @returns The lines.
   */
  public getLines(windowInMilliseconds: number, getPluginName: GetPluginName): string[] {
    const entries = [...this.entries.values()].reverse();
    const lines = entries.slice(0, MAX_NOTICE_CULPRITS).map(({ count, firstTimestamp, lastTimestamp, total }) => {
      const repeated = count > 1 ? ` Named ${String(count)} times since ${formatTime(firstTimestamp)}.` : '';
      return `${formatTime(lastTimestamp)}: ${formatBlockedNoticeText(total, windowInMilliseconds, getPluginName)}${repeated}`;
    });
    if (entries.length > MAX_NOTICE_CULPRITS) {
      lines.push(`And ${String(entries.length - MAX_NOTICE_CULPRITS)} more before.`);
    }
    return lines;
  }
}

/**
 * The freezes of the last while, so many short freezes count together.
 */
export class BlockedTimeWindow {
  private entries: WindowEntry[] = [];

  public constructor(public readonly windowInMilliseconds: number) {}

  /**
   * Adds the freezes of a segment.
   *
   * @param segmentTimestamp - When the segment started, in milliseconds since the epoch.
   * @param analysis - The segment's analysis.
   */
  public add(segmentTimestamp: number, analysis: FreezeSegmentAnalysis): void {
    for (const freeze of analysis.freezes) {
      this.entries.push({
        credits: freeze.credits,
        durationInMilliseconds: freeze.durationInMilliseconds,
        timestamp: segmentTimestamp + freeze.startOffsetInMilliseconds
      });
    }
  }

  /**
   * The blocked time of the freezes that started within the window.
   *
   * @param now - The current time, in milliseconds since the epoch.
   * @returns The totals.
   */
  public getTotals(now: number): BlockedTimeTotals {
    this.entries = this.entries.filter((entry) => entry.timestamp >= now - this.windowInMilliseconds);
    const totals = new Map<string, BlockedTimeTotal>();
    let blockedTime = 0;
    for (const entry of this.entries) {
      blockedTime += entry.durationInMilliseconds;
      for (const credit of entry.credits) {
        const key = getFreezeCulpritKey(credit.culprit);
        totals.set(key, { culprit: credit.culprit, timeInMilliseconds: (totals.get(key)?.timeInMilliseconds ?? 0) + credit.timeInMilliseconds });
      }
    }
    return {
      blockedTimeInMilliseconds: Math.min(blockedTime, this.windowInMilliseconds),
      culprits: [...totals.values()]
        .map(({ culprit, timeInMilliseconds }) => ({ culprit, timeInMilliseconds: Math.min(timeInMilliseconds, this.windowInMilliseconds) }))
        .sort((a, b) => b.timeInMilliseconds - a.timeInMilliseconds)
    };
  }
}

/**
 * Keeps a notice for the same culprit from coming back too soon.
 */
export class NoticeCooldown {
  private readonly lastNoticeTimes = new Map<string, number>();

  public constructor(private readonly getCooldownInMilliseconds: () => number) {}

  /**
   * Whether a notice for the culprit may show now; if so, the cooldown starts.
   *
   * @param culprit - The culprit.
   * @param now - The current time, in milliseconds since the epoch.
   * @returns Whether to show it.
   */
  public tryTake(culprit: FreezeCulprit, now: number): boolean {
    const key = getFreezeCulpritKey(culprit);
    const last = this.lastNoticeTimes.get(key);
    if (last !== undefined && now - last < this.getCooldownInMilliseconds()) {
      return false;
    }
    this.lastNoticeTimes.set(key, now);
    return true;
  }
}

/**
 * The notice text.
 *
 * @param total - The culprit with the most blocked time.
 * @param windowInMilliseconds - The window.
 * @param getPluginName - Gives a plugin id its name.
 * @returns `<name> blocked the window for 38 of the last 60 s`.
 */
export function formatBlockedNoticeText(total: BlockedTimeTotal, windowInMilliseconds: number, getPluginName: GetPluginName): string {
  return `${formatFreezeCulprit(total.culprit, getPluginName)} blocked the window for ${formatSeconds(total.timeInMilliseconds)} of the last ${formatSeconds(windowInMilliseconds)} s.`;
}

/**
 * Names a culprit.
 *
 * @param culprit - The culprit.
 * @param getPluginName - Gives a plugin id its name, or `null` for a plugin that is not installed.
 * @returns `<plugin name> (<plugin id>)`, `Obsidian`, `Garbage collection` or `Other scripts`.
 */
export function formatFreezeCulprit(culprit: FreezeCulprit, getPluginName: GetPluginName): string {
  switch (culprit.kind) {
    case 'garbageCollector': {
      return 'Garbage collection';
    }
    case 'obsidian': {
      return 'Obsidian';
    }
    case 'plugin': {
      const pluginName = getPluginName(culprit.pluginId);
      return pluginName === null ? culprit.pluginId : `${pluginName} (${culprit.pluginId})`;
    }
    default: {
      return 'Other scripts';
    }
  }
}

/**
 * The report the `Copy report` button copies: the window's totals and each recent segment, as plain text for an issue.
 *
 * @param totals - The window's totals.
 * @param windowInMilliseconds - The window.
 * @param records - The recent segments, oldest first.
 * @param getPluginName - Gives a plugin id its name.
 * @returns The report.
 */
export function formatFreezeProfileReport(totals: BlockedTimeTotals, windowInMilliseconds: number, records: readonly FreezeProfileRecord[], getPluginName: GetPluginName): string {
  const lines: string[] = [
    `Blocked for ${formatSeconds(totals.blockedTimeInMilliseconds)} of the last ${formatSeconds(windowInMilliseconds)} s.`
  ];
  for (const total of totals.culprits) {
    lines.push(`- ${formatFreezeCulprit(total.culprit, getPluginName)}: ${formatSeconds(total.timeInMilliseconds)} s`);
  }

  for (const record of records) {
    lines.push('', formatFreezeProfileSummary(record));
    for (const share of record.analysis.shares) {
      lines.push(`- ${formatShare(share, record.analysis.blockedTimeInMilliseconds, getPluginName)}`);
      for (const frame of share.heaviestStack) {
        lines.push(`    at ${frame}`);
      }
    }
    if (record.activity) {
      lines.push(`Last activity: ${record.activity}`);
    }
    if (record.profileFilePath !== null) {
      lines.push(`Profile: ${record.profileFilePath}`);
    }
  }
  return lines.join('\n');
}

/**
 * One line about a segment: when, how long it was blocked, how many freezes and the longest.
 *
 * @param record - The segment.
 * @returns The text.
 */
export function formatFreezeProfileSummary(record: FreezeProfileRecord): string {
  const { analysis } = record;
  const longest = Math.max(0, ...analysis.freezes.map((freeze) => freeze.durationInMilliseconds));
  return `${formatTime(record.timestamp)}: blocked ${formatSeconds(analysis.blockedTimeInMilliseconds)} of ${formatSeconds(analysis.durationInMilliseconds)} s in ${String(analysis.freezes.length)} freeze(s), the longest ${formatSeconds(longest)} s; garbage collection ${formatSeconds(analysis.garbageCollectionInMilliseconds)} s.`;
}

/**
 * One JSON object per line, written beside the freeze monitor's own lines in `freeze-trail.jsonl`.
 *
 * @param record - The segment.
 * @param getPluginName - Gives a plugin id its name.
 * @returns The line, with its line break.
 */
export function formatFreezeProfileTrailLine(record: FreezeProfileRecord, getPluginName: GetPluginName): string {
  const { analysis } = record;
  return `${
    JSON.stringify({
      /* eslint-disable perfectionist/sort-objects -- The time leads, so the file reads as a log. */
      time: new Date(record.timestamp).toISOString(),
      entryType: 'cpu-profile',
      segmentDurationInMilliseconds: round(analysis.durationInMilliseconds),
      blockedTimeInMilliseconds: round(analysis.blockedTimeInMilliseconds),
      freezeCount: analysis.freezes.length,
      longestFreezeInMilliseconds: round(Math.max(0, ...analysis.freezes.map((freeze) => freeze.durationInMilliseconds))),
      garbageCollectionInMilliseconds: round(analysis.garbageCollectionInMilliseconds),
      activity: record.activity,
      shares: analysis.shares.map((share) => ({
        source: formatFreezeCulprit(share.culprit, getPluginName),
        ownTimeInMilliseconds: round(share.ownTimeInMilliseconds),
        garbageCollectionInMilliseconds: round(share.garbageCollectionInMilliseconds),
        heaviestStack: share.heaviestStack
      })),
      profileFilePath: record.profileFilePath,
      profilerOwnTimeInMilliseconds: round(record.ownTimeInMilliseconds),
      profilerWaitInMilliseconds: round(record.waitInMilliseconds),
      unrecordedGapInMilliseconds: round(record.unrecordedGapInMilliseconds)
      /* eslint-enable perfectionist/sort-objects -- The time leads, so the file reads as a log. */
    })
  }\n`;
}

/**
 * One culprit's share of a segment.
 *
 * @param share - The share.
 * @param blockedTimeInMilliseconds - The segment's blocked time.
 * @param getPluginName - Gives a plugin id its name.
 * @returns `Vault Caretaker (vault-caretaker) 7.4 s, 82% (garbage collection 1.2 s)`.
 */
export function formatShare(share: FreezeCulpritShare, blockedTimeInMilliseconds: number, getPluginName: GetPluginName): string {
  const time = getShareTime(share);
  const percent = blockedTimeInMilliseconds > 0 ? Math.round(time / blockedTimeInMilliseconds * PERCENT) : 0;
  const garbageCollection = share.garbageCollectionInMilliseconds > 0 && share.culprit.kind !== 'garbageCollector'
    ? ` (garbage collection ${formatSeconds(share.garbageCollectionInMilliseconds)} s)`
    : '';
  return `${formatFreezeCulprit(share.culprit, getPluginName)} ${formatSeconds(time)} s, ${String(percent)}%${garbageCollection}`;
}

function formatSeconds(milliseconds: number): string {
  const seconds = milliseconds / MILLISECONDS_IN_SECOND;
  return Number.isSafeInteger(seconds) ? String(seconds) : seconds.toFixed(1);
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString();
}

function round(milliseconds: number): number {
  return Math.round(milliseconds * ROUNDING_FACTOR) / ROUNDING_FACTOR;
}
