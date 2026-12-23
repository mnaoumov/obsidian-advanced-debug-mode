// Pure helpers of the freeze monitor. Nothing here touches Node.js or the DOM, so all of it runs in the unit tests as it
// runs in the app.

export enum FreezeEntryType {
  LongAnimationFrame = 'long-animation-frame',
  LongTask = 'longtask'
}

/**
 * Where a freeze's time went, as far as Chromium attributes it.
 */
export interface FreezeAttribution {
  readonly durationInMilliseconds: number;
  // How the script was entered, such as `TimerHandler:setTimeout` or `DOMWindow.onclick`; empty when not reported.
  readonly invoker: string;
  readonly source: FreezeSource;
}

/**
 * One freeze: a frame or task that kept the renderer busy past the threshold.
 */
export interface FreezeRecord {
  // What was running when the freeze started: the last command and how long ago it started.
  readonly activity: string;
  readonly attributions: readonly FreezeAttribution[];
  // The part of the duration that blocked input: what is over 50 ms in each task of the frame.
  readonly blockingDurationInMilliseconds: number;
  readonly durationInMilliseconds: number;
  readonly entryType: FreezeEntryType;
  readonly timestamp: number;
}

/**
 * Who ran the code behind (part of) a freeze.
 */
export type FreezeSource = ObsidianFreezeSource | PluginFreezeSource | ScriptFreezeSource | UnattributedFreezeSource;

/**
 * The `long-animation-frame` entry fields the monitor reads. A structural type, so the tests can build one.
 */
export interface LongAnimationFrameEntryLike {
  readonly blockingDuration: number;
  readonly duration: number;
  readonly scripts: readonly LongAnimationFrameScriptLike[];
  readonly startTime: number;
}

interface BuildFreezeRecordFromLongAnimationFrameOptions {
  readonly activity: string;
  // `Date.now()` minus `performance.now()`, which turns an entry's start time into a wall-clock time.
  readonly timeOrigin: number;
}

type BuildFreezeRecordFromLongTaskOptions = BuildFreezeRecordFromLongAnimationFrameOptions;

interface LongAnimationFrameScriptLike {
  readonly duration: number;
  readonly invoker: string;
  readonly sourceURL: string;
}

interface ObsidianFreezeSource {
  readonly kind: 'obsidian';
}

interface PluginFreezeSource {
  readonly kind: 'plugin';
  readonly pluginId: string;
}

// A script with a URL that names neither Obsidian nor a plugin.
interface ScriptFreezeSource {
  readonly kind: 'script';
  readonly url: string;
}

// Time Chromium did not attribute to any script. On desktop that includes every plugin's code: Chromium drops the script
// entries of code whose source URL is `plugin:<id>`, which is how both of Obsidian's plugin loaders name a plugin.
interface UnattributedFreezeSource {
  readonly kind: 'unattributed';
}

interface VisibilityChange {
  readonly isHidden: boolean;
  readonly timestamp: number;
}

// Each task that runs longer than this blocks input for the rest, which is how Chromium defines `blockingDuration`.
const LONG_TASK_THRESHOLD_IN_MILLISECONDS = 50;
const MILLISECONDS_IN_SECOND = 1000;
// The trail keeps durations to a tenth of a millisecond.
const ROUNDING_FACTOR = 10;
// An entry is delivered right after its task, so only the latest changes are ever looked up.
const VISIBILITY_CHANGE_CAPACITY = 100;

/**
 * Obsidian's own scripts: `app://obsidian.md/` on the desktop app, `http://localhost/` and `capacitor://localhost/` on
 * the mobile app.
 */
const OBSIDIAN_SCRIPT_URL_REGEXP = /^(?:app:\/\/obsidian\.md|https?:\/\/localhost|capacitor:\/\/localhost)\//;

/**
 * Both of Obsidian's plugin loaders name a plugin's script `plugin:<url-encoded id>`.
 */
const PLUGIN_SCRIPT_URL_REGEXP = /^plugin:(?<EncodedPluginId>[^:\s/]+)/;

/**
 * A fixed-size ring of the latest freezes, kept in memory for the history view and the status bar. The trail file is
 * what survives a crash; this only spares a read of it.
 */
export class FreezeHistory {
  private readonly records: FreezeRecord[] = [];

  public constructor(private readonly capacity: number) {}

  public add(record: FreezeRecord): void {
    this.records.push(record);
    if (this.records.length > this.capacity) {
      this.records.shift();
    }
  }

  public getRecords(): readonly FreezeRecord[] {
    return [...this.records];
  }
}

/**
 * When the window was hidden and when it was visible, for entries that are delivered after the state may have changed.
 */
export class VisibilityHistory {
  // Newest first.
  private readonly changes: VisibilityChange[];

  public constructor(isInitiallyHidden: boolean) {
    this.changes = [{ isHidden: isInitiallyHidden, timestamp: -Infinity }];
  }

  /**
   * Adds a change.
   *
   * @param timestamp - When it happened, on the clock of `performance.now()`.
   * @param isHidden - Whether the window is hidden from then on.
   */
  public add(timestamp: number, isHidden: boolean): void {
    this.changes.unshift({ isHidden, timestamp });
    if (this.changes.length > VISIBILITY_CHANGE_CAPACITY) {
      this.changes.pop();
    }
  }

  /**
   * Whether the window was hidden at a time.
   *
   * @param timestamp - The time, on the clock of `performance.now()`.
   * @returns Whether it was hidden; `false` for a time before the changes that are kept.
   */
  public isHiddenAt(timestamp: number): boolean {
    return this.changes.find((change) => change.timestamp <= timestamp)?.isHidden ?? false;
  }
}

/**
 * Builds a freeze record from a `long-animation-frame` entry, grouping the script time by source and adding what
 * Chromium left unattributed.
 *
 * @param entry - The entry.
 * @param options - The context.
 * @returns The record.
 */
export function buildFreezeRecordFromLongAnimationFrame(entry: LongAnimationFrameEntryLike, options: BuildFreezeRecordFromLongAnimationFrameOptions): FreezeRecord {
  const attributions: FreezeAttribution[] = [];
  for (const script of entry.scripts) {
    const source = classifyScriptUrl(script.sourceURL);
    const previous = attributions.find((attribution) => getFreezeSourceKey(attribution.source) === getFreezeSourceKey(source));
    if (previous) {
      attributions[attributions.indexOf(previous)] = { ...previous, durationInMilliseconds: previous.durationInMilliseconds + script.duration };
    } else {
      attributions.push({ durationInMilliseconds: script.duration, invoker: script.invoker, source });
    }
  }

  const attributedInMilliseconds = attributions.reduce((sum, attribution) => sum + attribution.durationInMilliseconds, 0);
  const unattributedInMilliseconds = entry.duration - attributedInMilliseconds;
  if (unattributedInMilliseconds >= LONG_TASK_THRESHOLD_IN_MILLISECONDS || attributions.length === 0) {
    attributions.push({ durationInMilliseconds: Math.max(unattributedInMilliseconds, 0), invoker: '', source: { kind: 'unattributed' } });
  }

  attributions.sort((a, b) => b.durationInMilliseconds - a.durationInMilliseconds);
  return {
    activity: options.activity,
    attributions,
    blockingDurationInMilliseconds: entry.blockingDuration,
    durationInMilliseconds: entry.duration,
    entryType: FreezeEntryType.LongAnimationFrame,
    timestamp: Math.round(options.timeOrigin + entry.startTime)
  };
}

/**
 * Builds a freeze record from a `longtask` entry, which says how long the task ran and nothing about whose code it was.
 *
 * @param entry - The entry.
 * @param options - The context.
 * @returns The record.
 */
export function buildFreezeRecordFromLongTask(entry: Pick<LongAnimationFrameEntryLike, 'duration' | 'startTime'>, options: BuildFreezeRecordFromLongTaskOptions): FreezeRecord {
  return {
    activity: options.activity,
    attributions: [{ durationInMilliseconds: entry.duration, invoker: '', source: { kind: 'unattributed' } }],
    blockingDurationInMilliseconds: Math.max(entry.duration - LONG_TASK_THRESHOLD_IN_MILLISECONDS, 0),
    durationInMilliseconds: entry.duration,
    entryType: FreezeEntryType.LongTask,
    timestamp: Math.round(options.timeOrigin + entry.startTime)
  };
}

/**
 * Names the source of a script from its URL.
 *
 * @param url - The script's source URL, as a `long-animation-frame` script entry reports it.
 * @returns The source.
 */
export function classifyScriptUrl(url: string): FreezeSource {
  const encodedPluginId = PLUGIN_SCRIPT_URL_REGEXP.exec(url)?.groups?.['EncodedPluginId'];
  if (encodedPluginId !== undefined) {
    return { kind: 'plugin', pluginId: decodePluginId(encodedPluginId) };
  }

  if (OBSIDIAN_SCRIPT_URL_REGEXP.test(url)) {
    return { kind: 'obsidian' };
  }

  return url === '' ? { kind: 'unattributed' } : { kind: 'script', url };
}

/**
 * Formats a duration for the status bar and the history: `850 ms`, or `1.2 s` from a second on.
 *
 * @param milliseconds - The duration.
 * @returns The text.
 */
export function formatFreezeDuration(milliseconds: number): string {
  return milliseconds >= MILLISECONDS_IN_SECOND ? `${(milliseconds / MILLISECONDS_IN_SECOND).toFixed(1)} s` : `${String(Math.round(milliseconds))} ms`;
}

/**
 * Formats the source of a freeze in plain text. The history shows a plugin's name as code instead.
 *
 * @param source - The source.
 * @param getPluginName - Gives a plugin id its name, or `null` for a plugin that is not installed.
 * @returns `Obsidian`, `<plugin name> (<plugin id>)`, the script URL, or `Not attributed`.
 */
export function formatFreezeSource(source: FreezeSource, getPluginName: (pluginId: string) => null | string): string {
  switch (source.kind) {
    case 'obsidian': {
      return 'Obsidian';
    }
    case 'plugin': {
      const pluginName = getPluginName(source.pluginId);
      return pluginName === null ? source.pluginId : `${pluginName} (${source.pluginId})`;
    }
    case 'script': {
      return source.url;
    }
    default: {
      return 'Not attributed';
    }
  }
}

/**
 * The status bar readout: how many freezes, and the longest of them.
 *
 * @param records - The freezes so far.
 * @returns The text.
 */
export function formatFreezeStatusBarText(records: readonly FreezeRecord[]): string {
  if (records.length === 0) {
    return 'Freezes: 0';
  }

  const longest = Math.max(...records.map((record) => record.durationInMilliseconds));
  return `Freezes: ${String(records.length)}, longest ${formatFreezeDuration(longest)}`;
}

/**
 * One JSON object per line, so a trail cut short by a crash still parses up to its last whole line.
 *
 * @param record - The freeze.
 * @param getPluginName - Gives a plugin id its name.
 * @returns The line, with its line break.
 */
export function formatFreezeTrailLine(record: FreezeRecord, getPluginName: (pluginId: string) => null | string): string {
  return `${
    JSON.stringify({
      /* eslint-disable perfectionist/sort-objects -- The time leads, so the file reads as a log. */
      time: new Date(record.timestamp).toISOString(),
      durationInMilliseconds: round(record.durationInMilliseconds),
      blockingDurationInMilliseconds: round(record.blockingDurationInMilliseconds),
      entryType: record.entryType,
      activity: record.activity,
      attributions: record.attributions.map((attribution) => ({
        source: formatFreezeSource(attribution.source, getPluginName),
        durationInMilliseconds: round(attribution.durationInMilliseconds),
        invoker: attribution.invoker
      }))
      /* eslint-enable perfectionist/sort-objects -- The time leads, so the file reads as a log. */
    })
  }\n`;
}

/**
 * Whether a freeze threshold is valid: a whole number of milliseconds, 50 or more, since Chromium reports nothing shorter.
 *
 * @param value - The value.
 * @returns Whether it is valid.
 */
export function isValidFreezeThreshold(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= LONG_TASK_THRESHOLD_IN_MILLISECONDS;
}

function decodePluginId(encodedPluginId: string): string {
  try {
    return decodeURIComponent(encodedPluginId);
  } catch {
    return encodedPluginId;
  }
}

function getFreezeSourceKey(source: FreezeSource): string {
  switch (source.kind) {
    case 'plugin': {
      return `plugin:${source.pluginId}`;
    }
    case 'script': {
      return `script:${source.url}`;
    }
    default: {
      return source.kind;
    }
  }
}

function round(milliseconds: number): number {
  return Math.round(milliseconds * ROUNDING_FACTOR) / ROUNDING_FACTOR;
}
