// Helpers that turn analyzed segments into what the user sees: the blocked time per culprit over the last minute,
// whether to show a notice, and the texts of the notice, the trail line and the copied report. The `append...` ones
// build what the app shows, with a plugin's name as code and no id; the `format...` ones give plain text with the id,
// which an issue or the trail needs.

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';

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
  // Whether the keep-alive profile ran beside the segment. Without it, which is only while DevTools is open, each start
  // blocks the window, and segments are longer.
  readonly hadKeepAlive: boolean;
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
 * What the one open notice says, and what the details keep of every notice: a line per culprit, so blocking that goes on while nobody is there adds to the notice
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
   * Renders the lines of the notice, the latest culprit first, in place of what the element holds.
   *
   * @param containerEl - The element the lines go in, a `div` each.
   * @param windowInMilliseconds - The window.
   * @param getPluginName - Gives a plugin id its name.
   */
  public renderLines(containerEl: HTMLElement, windowInMilliseconds: number, getPluginName: GetPluginName): void {
    containerEl.empty();
    const entries = [...this.entries.values()].reverse();
    for (const { count, firstTimestamp, lastTimestamp, total } of entries.slice(0, MAX_NOTICE_CULPRITS)) {
      const lineEl = containerEl.createDiv();
      lineEl.appendText(`${formatTime(lastTimestamp)}: `);
      appendFreezeCulprit(lineEl, total.culprit, getPluginName);
      lineEl.appendText(` blocked the window for ${formatSeconds(total.timeInMilliseconds)} of the last ${formatSeconds(windowInMilliseconds)} s.`);
      if (count > 1) {
        lineEl.appendText(` Named ${String(count)} times since ${formatTime(firstTimestamp)}.`);
      }
    }
    if (entries.length > MAX_NOTICE_CULPRITS) {
      containerEl.createDiv({ text: `And ${String(entries.length - MAX_NOTICE_CULPRITS)} more before.` });
    }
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
    // Dropped here and not in `getTotals`, which is also asked about a time before the latest one.
    this.entries = this.entries.filter((entry) => entry.timestamp >= segmentTimestamp - this.windowInMilliseconds);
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
   * @param now - The end of the window, in milliseconds since the epoch: the current time, or an earlier one within the
   * latest segment.
   * @returns The totals.
   */
  public getTotals(now: number): BlockedTimeTotals {
    const entries = this.entries.filter((entry) => entry.timestamp >= now - this.windowInMilliseconds && entry.timestamp <= now);
    const totals = new Map<string, BlockedTimeTotal>();
    let blockedTime = 0;
    for (const entry of entries) {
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
 * Names a culprit in the app: a plugin by its name as code, or by its id when it is not installed; the rest as text.
 *
 * @param element - The element to append to.
 * @param culprit - The culprit.
 * @param getPluginName - Gives a plugin id its name, or `null` for a plugin that is not installed.
 */
export function appendFreezeCulprit(element: DocumentFragment | HTMLElement, culprit: FreezeCulprit, getPluginName: GetPluginName): void {
  if (culprit.kind === 'plugin') {
    appendCodeBlock(element, getPluginName(culprit.pluginId) ?? culprit.pluginId);
  } else {
    element.appendText(formatFreezeCulprit(culprit, getPluginName));
  }
}

/**
 * One culprit's share of a segment, as {@link formatShare} gives it, with the plugin's name as code and without its id.
 *
 * @param element - The element to append to.
 * @param share - The share.
 * @param blockedTimeInMilliseconds - The segment's blocked time.
 * @param getPluginName - Gives a plugin id its name.
 */
export function appendShare(element: DocumentFragment | HTMLElement, share: FreezeCulpritShare, blockedTimeInMilliseconds: number, getPluginName: GetPluginName): void {
  appendFreezeCulprit(element, share.culprit, getPluginName);
  element.appendText(` ${formatShareTime(share, blockedTimeInMilliseconds)}`);
}

/**
 * Names a culprit in plain text, with the id, for the copied report and the trail.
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
 * The report the `Copy report` button copies and the notice saves: the window's totals and each recent segment, as plain text for an issue.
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
      hadKeepAlive: record.hadKeepAlive,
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
  return `${formatFreezeCulprit(share.culprit, getPluginName)} ${formatShareTime(share, blockedTimeInMilliseconds)}`;
}

/**
 * The file name of a notice's report.
 *
 * @param timestamp - When the notice opened, in milliseconds since the epoch.
 * @returns `freeze-report-<time>.md`.
 */
export function getFreezeReportFileName(timestamp: number): string {
  return `freeze-report-${new Date(timestamp).toISOString().replaceAll(':', '-')}.md`;
}

function formatSeconds(milliseconds: number): string {
  const seconds = milliseconds / MILLISECONDS_IN_SECOND;
  return Number.isSafeInteger(seconds) ? String(seconds) : seconds.toFixed(1);
}

function formatShareTime(share: FreezeCulpritShare, blockedTimeInMilliseconds: number): string {
  const time = getShareTime(share);
  const percent = blockedTimeInMilliseconds > 0 ? Math.round(time / blockedTimeInMilliseconds * PERCENT) : 0;
  const garbageCollection = share.garbageCollectionInMilliseconds > 0 && share.culprit.kind !== 'garbageCollector'
    ? ` (garbage collection ${formatSeconds(share.garbageCollectionInMilliseconds)} s)`
    : '';
  return `${formatSeconds(time)} s, ${String(percent)}%${garbageCollection}`;
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString();
}

function round(milliseconds: number): number {
  return Math.round(milliseconds * ROUNDING_FACTOR) / ROUNDING_FACTOR;
}
