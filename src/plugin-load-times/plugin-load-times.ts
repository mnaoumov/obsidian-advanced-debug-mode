/**
 * The per-plugin load times and the startup report built from them.
 *
 * Ported from `Startup Metrics Logger` (MIT), which times each `app.plugins.loadPlugin` call, reports the plugins
 * slowest first with the time to layout ready, and appends one JSON line per startup to a history file.
 *
 * Its license, kept as it requires:
 *
 * MIT License
 *
 * Copyright (c) 2026
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';

export interface PluginLoadTime {
  // Reading and evaluating `main.js` and constructing the plugin, up to the point Obsidian registers it; `null` when the
  // load never got there (a missing manifest, a script that throws) or did not go through Obsidian's own load.
  readonly evaluationTimeInMilliseconds: null | number;
  // Whether the plugin loaded before the layout was ready, that is, as part of the startup.
  readonly isStartup: boolean;
  // Obsidian's own load only: a delay this plugin added before or after it is not part of it.
  readonly loadTimeInMilliseconds: number;
  readonly pluginId: string;
  // `Date.now()` when the load finished.
  readonly timestamp: number;
}

/**
 * One plugin's load times over the recorded startups.
 */
export interface PluginLoadTimeStatistics {
  readonly evaluationTimes: null | Statistics;
  readonly id: string;
  readonly loadTimes: Statistics;
  // Over the startups that recorded the split, which those before it did not.
  readonly onloadTimes: null | Statistics;
}

export interface StartupReport {
  // The startup delays this plugin added (plugin load delays, metadata cache and layout delays), which the time to
  // layout ready includes and the plugin load times do not.
  readonly appliedDelayInMilliseconds: number;
  // Where the CPU profile of this startup was saved; `null` when the startup was not profiled or the profile was not saved.
  readonly cpuProfilePath: null | string;
  readonly enabledPluginCount: number;
  readonly obsidianVersion: string;
  readonly platform: string;
  // Slowest first.
  readonly plugins: readonly StartupReportPlugin[];
  // The plugins that loaded before this one, so their loads could not be measured.
  readonly pluginsNotMeasured: readonly StartupReportPluginName[];
  readonly pluginsTotalInMilliseconds: number;
  // `Date.now()` at layout ready.
  readonly timestamp: number;
  // `performance.now()` at layout ready: the time since the window started loading.
  readonly timeToLayoutReadyInMilliseconds: number;
}

export interface Statistics {
  readonly count: number;
  readonly max: number;
  readonly median: number;
  readonly min: number;
}

interface BuildStartupReportParams {
  readonly appliedDelayInMilliseconds: number;
  readonly cpuProfilePath: null | string;
  readonly enabledPluginCount: number;
  readonly getMainJsSizeInBytes: (pluginId: string) => null | number;
  readonly getManifest: (pluginId: string) => null | PluginManifestInfo;
  readonly loadTimes: readonly PluginLoadTime[];
  readonly obsidianVersion: string;
  readonly platform: string;
  readonly pluginIdsNotMeasured: readonly string[];
  readonly timestamp: number;
  readonly timeToLayoutReadyInMilliseconds: number;
}

interface HistoryLine {
  readonly plugins?: unknown;
}

interface HistoryPluginEntry {
  readonly evaluationTimeInMilliseconds?: null | number;
  readonly id: string;
  readonly loadTimeInMilliseconds: number;
  readonly onloadTimeInMilliseconds?: null | number;
}

interface PluginManifestInfo {
  readonly name: string;
  readonly version: string;
}

interface PluginTimes {
  readonly evaluation: number[];
  readonly load: number[];
  readonly onload: number[];
}

interface SplitLoadTime {
  readonly evaluationTimeInMilliseconds: null | number;
  // `onload` and the plugin's stylesheet: the load time after the evaluation.
  readonly onloadTimeInMilliseconds: null | number;
}

interface StartupReportPlugin extends SplitLoadTime, StartupReportPluginName {
  readonly loadTimeInMilliseconds: number;
  // Evaluation scales with it.
  readonly mainJsSizeInBytes: null | number;
  readonly version: string;
}

interface StartupReportPluginName {
  readonly id: string;
  readonly name: string;
}

const DECIMALS_IN_HISTORY = 1;
const HALF = 2;
const KILOBYTE = 1024;
const PERCENT = 100;

/**
 * Collects the measured plugin loads, shared by the component that measures them and the one that reports them.
 */
export class PluginLoadTimes {
  private appliedStartupDelayInMilliseconds = 0;
  private readonly loadTimes: PluginLoadTime[] = [];
  // Where the startup's CPU profile is saved, once it is; `null` while the startup is not profiled.
  private startupCpuProfilePath: null | Promise<null | string> = null;

  public addAppliedStartupDelay(delayInMilliseconds: number): void {
    this.appliedStartupDelayInMilliseconds += delayInMilliseconds;
  }

  public getAppliedStartupDelayInMilliseconds(): number {
    return this.appliedStartupDelayInMilliseconds;
  }

  public getLaterLoadTimes(): readonly PluginLoadTime[] {
    return this.loadTimes.filter((loadTime) => !loadTime.isStartup);
  }

  /**
   * Where the startup's CPU profile was saved, once the recording has ended at layout ready.
   *
   * @returns The path, or `null` when the startup was not profiled or the profile was not saved.
   */
  public async getStartupCpuProfilePath(): Promise<null | string> {
    return await (this.startupCpuProfilePath ?? Promise.resolve(null));
  }

  public getStartupLoadTimes(): readonly PluginLoadTime[] {
    return this.loadTimes.filter((loadTime) => loadTime.isStartup);
  }

  /**
   * Whether the startup is being profiled. A profiled startup is measured too, so that its history entry exists to link
   * the profile from.
   */
  public isStartupProfiled(): boolean {
    return this.startupCpuProfilePath !== null;
  }

  public record(loadTime: PluginLoadTime): void {
    this.loadTimes.push(loadTime);
  }

  /**
   * Marks the startup as profiled.
   *
   * @param cpuProfilePath - Resolves to where the profile was saved, or to `null` when it was not; it must not reject.
   */
  public setStartupCpuProfilePath(cpuProfilePath: Promise<null | string>): void {
    this.startupCpuProfilePath = cpuProfilePath;
  }
}

export function buildStartupReport(params: BuildStartupReportParams): StartupReport {
  // A plugin loaded twice during the startup (disabled and enabled again by another plugin) keeps its last load.
  const latestLoadTimes = new Map<string, PluginLoadTime>();
  for (const loadTime of params.loadTimes) {
    latestLoadTimes.set(loadTime.pluginId, loadTime);
  }

  const plugins = [...latestLoadTimes.values()]
    .map((loadTime): StartupReportPlugin => {
      const manifest = params.getManifest(loadTime.pluginId);
      return {
        id: loadTime.pluginId,
        loadTimeInMilliseconds: loadTime.loadTimeInMilliseconds,
        mainJsSizeInBytes: params.getMainJsSizeInBytes(loadTime.pluginId),
        name: manifest?.name ?? loadTime.pluginId,
        ...splitLoadTime(loadTime),
        version: manifest?.version ?? ''
      };
    })
    .sort((a, b) => b.loadTimeInMilliseconds - a.loadTimeInMilliseconds || a.name.localeCompare(b.name));

  return {
    appliedDelayInMilliseconds: params.appliedDelayInMilliseconds,
    cpuProfilePath: params.cpuProfilePath,
    enabledPluginCount: params.enabledPluginCount,
    obsidianVersion: params.obsidianVersion,
    platform: params.platform,
    plugins,
    pluginsNotMeasured: params.pluginIdsNotMeasured.map((pluginId) => ({ id: pluginId, name: params.getManifest(pluginId)?.name ?? pluginId })),
    pluginsTotalInMilliseconds: plugins.reduce((total, plugin) => total + plugin.loadTimeInMilliseconds, 0),
    timestamp: params.timestamp,
    timeToLayoutReadyInMilliseconds: params.timeToLayoutReadyInMilliseconds
  };
}

export function formatBytes(bytes: null | number): string {
  if (bytes === null) {
    return '';
  }
  if (bytes < KILOBYTE) {
    return `${String(bytes)} B`;
  }
  if (bytes < KILOBYTE * KILOBYTE) {
    return `${(bytes / KILOBYTE).toFixed(0)} KB`;
  }
  return `${(bytes / KILOBYTE / KILOBYTE).toFixed(1)} MB`;
}

export function formatMilliseconds(milliseconds: number): string {
  return `${String(Math.round(milliseconds))} ms`;
}

export function formatMillisecondsOrEmpty(milliseconds: null | number): string {
  return milliseconds === null ? '' : formatMilliseconds(milliseconds);
}

/**
 * One JSON object per startup, ending in a newline, so a history cut short still parses up to its last whole line.
 */
export function formatStartupHistoryLine(report: StartupReport): string {
  return `${
    JSON.stringify({
      appliedDelayInMilliseconds: roundForHistory(report.appliedDelayInMilliseconds),
      cpuProfilePath: report.cpuProfilePath,
      enabledPluginCount: report.enabledPluginCount,
      obsidianVersion: report.obsidianVersion,
      platform: report.platform,
      plugins: report.plugins.map((plugin) => ({
        evaluationTimeInMilliseconds: roundForHistoryOrNull(plugin.evaluationTimeInMilliseconds),
        id: plugin.id,
        loadTimeInMilliseconds: roundForHistory(plugin.loadTimeInMilliseconds),
        mainJsSizeInBytes: plugin.mainJsSizeInBytes,
        onloadTimeInMilliseconds: roundForHistoryOrNull(plugin.onloadTimeInMilliseconds),
        version: plugin.version
      })),
      pluginsNotMeasured: report.pluginsNotMeasured.map((plugin) => plugin.id),
      pluginsTotalInMilliseconds: roundForHistory(report.pluginsTotalInMilliseconds),
      time: new Date(report.timestamp).toISOString(),
      timeToLayoutReadyInMilliseconds: roundForHistory(report.timeToLayoutReadyInMilliseconds)
    })
  }\n`;
}

/**
 * Min, median and max per plugin over the startups in the history, slowest median first, so a plugin that is slow on
 * every startup stands apart from one that was slow once. Lines that do not parse (a line cut short by a crash, a
 * foreign line) are skipped.
 */
export function getPluginLoadTimeStatistics(historyText: string): PluginLoadTimeStatistics[] {
  const timesByPluginId = new Map<string, PluginTimes>();
  for (const line of historyText.split('\n')) {
    for (const plugin of parseHistoryPlugins(line)) {
      let times = timesByPluginId.get(plugin.id);
      if (!times) {
        times = { evaluation: [], load: [], onload: [] };
        timesByPluginId.set(plugin.id, times);
      }
      times.load.push(plugin.loadTimeInMilliseconds);
      if (!(typeof plugin.evaluationTimeInMilliseconds === 'number' && typeof plugin.onloadTimeInMilliseconds === 'number')) {
        continue;
      }

      times.evaluation.push(plugin.evaluationTimeInMilliseconds);
      times.onload.push(plugin.onloadTimeInMilliseconds);
    }
  }

  return [...timesByPluginId]
    .map(([id, times]): PluginLoadTimeStatistics => ({
      evaluationTimes: getStatistics(times.evaluation),
      id,
      // Every plugin in the map has at least one load time.
      loadTimes: ensureNonNullable(getStatistics(times.load)),
      onloadTimes: getStatistics(times.onload)
    }))
    .sort((a, b) => b.loadTimes.median - a.loadTimes.median || a.id.localeCompare(b.id));
}

export function getShareInPercent(plugin: StartupReportPlugin, report: StartupReport): number {
  return report.pluginsTotalInMilliseconds > 0 ? plugin.loadTimeInMilliseconds / report.pluginsTotalInMilliseconds * PERCENT : 0;
}

/**
 * The evaluation and the onload of one load, both `null` when the evaluation was not seen.
 */
export function splitLoadTime(loadTime: PluginLoadTime): SplitLoadTime {
  if (loadTime.evaluationTimeInMilliseconds === null) {
    return { evaluationTimeInMilliseconds: null, onloadTimeInMilliseconds: null };
  }
  return {
    evaluationTimeInMilliseconds: loadTime.evaluationTimeInMilliseconds,
    onloadTimeInMilliseconds: loadTime.loadTimeInMilliseconds - loadTime.evaluationTimeInMilliseconds
  };
}

function getStatistics(values: readonly number[]): null | Statistics {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / HALF);
  const upperMiddle = ensureNonNullable(sorted[middle]);
  const median = sorted.length % HALF === 0 ? (ensureNonNullable(sorted[middle - 1]) + upperMiddle) / HALF : upperMiddle;
  return {
    count: sorted.length,
    max: ensureNonNullable(sorted.at(-1)),
    median,
    min: ensureNonNullable(sorted[0])
  };
}

function isHistoryPluginEntry(value: unknown): value is HistoryPluginEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Partial<Record<keyof HistoryPluginEntry, unknown>>;
  return typeof entry.id === 'string' && typeof entry.loadTimeInMilliseconds === 'number';
}

function parseHistoryPlugins(line: string): HistoryPluginEntry[] {
  if (line.trim() === '') {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return [];
  }
  const { plugins } = parsed as HistoryLine;
  return Array.isArray(plugins) ? plugins.filter(isHistoryPluginEntry) : [];
}

function roundForHistory(value: number): number {
  return Number(value.toFixed(DECIMALS_IN_HISTORY));
}

function roundForHistoryOrNull(value: null | number): null | number {
  return value === null ? null : roundForHistory(value);
}
