// Pure builders of the performance report. Nothing here touches Obsidian, Node.js or the DOM, so all of it runs in the unit
// tests as it runs in the app.
//
// The report goes into bug reports and chat threads, so it holds no vault content and no path: plugins are named by their
// manifest name, id and version, a command id that is not a plain identifier keeps only its prefix (`Templater`, for one,
// names commands after template paths), and a script URL is never quoted.

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';

import type {
  FreezeEntryType,
  FreezeRecord,
  FreezeSource
} from '../freeze-monitor/freeze-monitor.ts';
import type {
  BlockedTimeTotals,
  FreezeProfileRecord
} from '../freeze-profiler/freeze-blame.ts';
import type {
  PluginLoadTimeStatistics,
  StartupReport
} from '../plugin-load-times/plugin-load-times.ts';

import { formatFreezeDuration } from '../freeze-monitor/freeze-monitor.ts';
import {
  formatFreezeCulprit,
  formatShare
} from '../freeze-profiler/freeze-blame.ts';
import { formatBytes } from '../memory/memory-monitor.ts';
import {
  formatBytes as formatFileSize,
  formatMilliseconds
} from '../plugin-load-times/plugin-load-times.ts';

export enum MemoryReadingSource {
  // The memory monitor's latest sample (`v8.getHeapStatistics()`, desktop).
  Monitor = 'memory monitor',
  // Chromium's `performance.memory`, read now: desktop and Android, rounded by Chromium.
  PerformanceMemory = 'performance.memory'
}

export interface BuildPerformanceReportParams {
  // The environment as `obsidian-lib`'s `formatBugReportEnvironment` renders it: a Markdown list.
  readonly environment: string;
  readonly freezes: FreezeReportInput;
  // `Date.now()` when the report was built.
  readonly generatedAt: number;
  readonly getPluginName: (pluginId: string) => null | string;
  // `null` where the runtime gives no heap reading (iOS).
  readonly memory: MemoryReading | null;
  readonly pluginName: string;
  readonly shouldMeasurePluginLoadTimes: boolean;
  readonly startup: null | StartupReport;
  // Over the recorded startups; `null` where no history is kept (mobile).
  readonly statistics: null | readonly PluginLoadTimeStatistics[];
}

/**
 * The freeze profiler's state when the report is built: the one source that names the plugin behind a freeze.
 */
export interface FreezeProfilerReportInput {
  // The profiled segments that held freezes, oldest first.
  readonly records: readonly FreezeProfileRecord[];
  // Over the last `windowInMilliseconds`.
  readonly totals: BlockedTimeTotals;
  readonly windowInMilliseconds: number;
}

/**
 * The freeze monitor's state when the report is built.
 */
export interface FreezeReportInput {
  // `null` when the monitor is off or the runtime reports neither entry type (iOS).
  readonly observedEntryType: FreezeEntryType | null;
  // `null` when the freeze profiler does not run: its setting is off, or the runtime has no debugger (mobile).
  readonly profiler: FreezeProfilerReportInput | null;
  readonly records: readonly FreezeRecord[];
  readonly shouldMonitorFreezes: boolean;
  readonly thresholdInMilliseconds: number;
}

/**
 * One reading of the JavaScript heap.
 */
export interface MemoryReading {
  // Bytes per minute over the monitor's samples; `null` when there is no such span.
  readonly growthPerMinuteInBytes: null | number;
  readonly heapLimitBytes: number;
  // Where the reading came from, which says how fresh and how exact it is.
  readonly source: MemoryReadingSource;
  readonly usedHeapBytes: number;
}

// D2: enough to name the culprit, short enough to paste into a chat thread; the rest is counted.
export const REPORT_PLUGIN_COUNT = 10;
export const REPORT_FREEZE_COUNT = 5;

const MILLISECONDS_IN_SECOND = 1000;
const PERCENT = 100;

// A command id that names no file: `<prefix>:<name>` of letters, digits, `_` and `-`.
const PLAIN_COMMAND_ID_REGEXP = /^[\w-]+:[\w-]+$/;
const COMMAND_PREFIX_REGEXP = /^(?<Prefix>[\w-]+):/;
const COMMAND_ACTIVITY_REGEXP = /^command (?<CommandId>\S+) (?<Ago>\d+s ago)$/;

/**
 * Builds the performance report: one plain-text block with the environment, the last measured startup, the worst
 * freezes and the heap.
 *
 * @param params - What the report is built from.
 * @returns The report, ending in a line break.
 */
export function buildPerformanceReport(params: BuildPerformanceReportParams): string {
  const lines = [
    `Performance report (${params.pluginName})`,
    `Generated: ${new Date(params.generatedAt).toISOString()}`,
    '',
    'Environment',
    params.environment,
    '',
    'Startup',
    ...formatStartupSection(params),
    '',
    'Freezes',
    ...formatFreezesSection(params.freezes, params.getPluginName),
    '',
    'Memory',
    ...formatMemorySection(params.memory)
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * Formats what was running at a freeze without naming a file: a command id that is not a plain identifier keeps only its
 * prefix.
 *
 * @param activity - The freeze record's activity, such as `command editor:save-file 2s ago`.
 * @returns The activity fit for the report, or `null` when no command had run (an empty activity) or the text is not one the
 * monitor writes.
 */
export function formatReportActivity(activity: string): null | string {
  const match = COMMAND_ACTIVITY_REGEXP.exec(activity);
  if (!match) {
    return null;
  }

  const commandId = getGroup(match, 'CommandId');
  const ago = getGroup(match, 'Ago');
  if (PLAIN_COMMAND_ID_REGEXP.test(commandId)) {
    return `command ${commandId} ${ago}`;
  }

  const prefixMatch = COMMAND_PREFIX_REGEXP.exec(commandId);
  return prefixMatch ? `command from ${getGroup(prefixMatch, 'Prefix')} ${ago}` : `command ${ago}`;
}

/**
 * Formats a freeze source without a script URL.
 *
 * @param source - The source.
 * @param getPluginName - Gives a plugin id its name, or `null` for a plugin that is not installed.
 * @returns `Obsidian`, `<plugin name> (<plugin id>)`, `another script` or `Not attributed`.
 */
export function formatReportFreezeSource(source: FreezeSource, getPluginName: (pluginId: string) => null | string): string {
  switch (source.kind) {
    case 'obsidian': {
      return 'Obsidian';
    }
    case 'plugin': {
      const pluginName = getPluginName(source.pluginId);
      return pluginName === null ? source.pluginId : `${pluginName} (${source.pluginId})`;
    }
    case 'script': {
      return 'another script';
    }
    default: {
      return 'Not attributed';
    }
  }
}

/**
 * Reads Chromium's non-standard `performance.memory`.
 *
 * @param performanceObject - The `performance` object.
 * @returns The used heap and its limit, or `null` where the runtime does not report them (iOS).
 */
export function readPerformanceMemory(performanceObject: object): MemoryReading | null {
  const memory: unknown = Reflect.get(performanceObject, 'memory');
  if (typeof memory !== 'object' || memory === null) {
    return null;
  }

  const usedHeapBytes: unknown = Reflect.get(memory, 'usedJSHeapSize');
  const heapLimitBytes: unknown = Reflect.get(memory, 'jsHeapSizeLimit');
  if (typeof usedHeapBytes !== 'number' || typeof heapLimitBytes !== 'number' || heapLimitBytes <= 0) {
    return null;
  }

  return {
    growthPerMinuteInBytes: null,
    heapLimitBytes,
    source: MemoryReadingSource.PerformanceMemory,
    usedHeapBytes
  };
}

function appendMoreLine(lines: string[], moreCount: number): void {
  if (moreCount > 0) {
    lines.push(`  - and ${String(moreCount)} more`);
  }
}

function formatFreezeProfilerLines(profiler: FreezeProfilerReportInput | null, getPluginName: (pluginId: string) => null | string): string[] {
  if (!profiler) {
    return ['- The freeze profiler does not run, so no freeze is charged to a plugin. It needs the desktop app and Name the plugin behind freezes on.'];
  }

  const culprits = profiler.totals.culprits
    .map((total) => `${formatFreezeCulprit(total.culprit, getPluginName)} ${formatSeconds(total.timeInMilliseconds)} s`)
    .join(', ');
  const lines = [
    `- Freeze profiler, blocked ${formatSeconds(profiler.totals.blockedTimeInMilliseconds)} s of the last ${formatSeconds(profiler.windowInMilliseconds)} s${culprits === '' ? '' : `: ${culprits}`}`,
    `- Profiled segments with freezes: ${String(profiler.records.length)}`
  ];
  const worst = [...profiler.records].sort((a, b) => b.analysis.blockedTimeInMilliseconds - a.analysis.blockedTimeInMilliseconds || b.timestamp - a.timestamp);
  for (const record of worst.slice(0, REPORT_FREEZE_COUNT)) {
    const { analysis } = record;
    const longest = Math.max(0, ...analysis.freezes.map((freeze) => freeze.durationInMilliseconds));
    const shares = analysis.shares.map((share) => formatShare(share, analysis.blockedTimeInMilliseconds, getPluginName)).join(', ');
    const activity = formatReportActivity(record.activity);
    lines.push(
      `  - ${new Date(record.timestamp).toISOString()}, blocked ${formatSeconds(analysis.blockedTimeInMilliseconds)} s in ${String(analysis.freezes.length)} freeze(s), the longest ${formatSeconds(longest)} s: ${shares}${activity === null ? '' : `; last ${activity}`}`
    );
  }
  appendMoreLine(lines, worst.length - REPORT_FREEZE_COUNT);
  return lines;
}

function formatFreezesSection(freezes: FreezeReportInput, getPluginName: (pluginId: string) => null | string): string[] {
  if (!freezes.shouldMonitorFreezes) {
    return ['- The freeze monitor is off. Turn on Monitor freezes in the plugin settings, then reproduce the problem.'];
  }

  if (freezes.observedEntryType === null) {
    return ['- This runtime reports neither long animation frames nor long tasks, so no freezes are recorded.'];
  }

  const lines = [
    `- Recorded this session: ${String(freezes.records.length)} at or over ${String(freezes.thresholdInMilliseconds)} ms (${freezes.observedEntryType})`
  ];
  const worst = [...freezes.records].sort((a, b) => b.durationInMilliseconds - a.durationInMilliseconds || b.timestamp - a.timestamp);
  for (const record of worst.slice(0, REPORT_FREEZE_COUNT)) {
    const attributions = record.attributions.length === 0
      ? 'Not attributed'
      : record.attributions
        .map((attribution) => `${formatReportFreezeSource(attribution.source, getPluginName)} ${formatFreezeDuration(attribution.durationInMilliseconds)}`)
        .join(', ');
    const activity = formatReportActivity(record.activity);
    lines.push(
      `  - ${formatFreezeDuration(record.durationInMilliseconds)} at ${new Date(record.timestamp).toISOString()}, blocking ${formatFreezeDuration(record.blockingDurationInMilliseconds)}: ${attributions}${activity === null ? '' : `; last ${activity}`}`
    );
  }
  appendMoreLine(lines, worst.length - REPORT_FREEZE_COUNT);
  lines.push(...formatFreezeProfilerLines(freezes.profiler, getPluginName));
  return lines;
}

function formatMemorySection(memory: MemoryReading | null): string[] {
  if (!memory) {
    return ['- This runtime does not report its heap.'];
  }

  const lines = [
    `- Heap: ${formatBytes(memory.usedHeapBytes)} of ${formatBytes(memory.heapLimitBytes)} (${(memory.usedHeapBytes / memory.heapLimitBytes * PERCENT).toFixed(0)}%), from ${memory.source}`
  ];
  if (memory.growthPerMinuteInBytes !== null) {
    const sign = memory.growthPerMinuteInBytes < 0 ? '-' : '+';
    lines.push(`- Growth: ${sign}${formatBytes(Math.abs(memory.growthPerMinuteInBytes))} per minute over the monitor's samples`);
  }
  return lines;
}

function formatPluginLabel(id: string, getPluginName: (pluginId: string) => null | string): string {
  const name = getPluginName(id);
  return name === null || name === id ? id : `${name} (${id})`;
}

function formatSeconds(milliseconds: number): string {
  const seconds = milliseconds / MILLISECONDS_IN_SECOND;
  return Number.isSafeInteger(seconds) ? String(seconds) : seconds.toFixed(1);
}

function formatStartupSection(params: BuildPerformanceReportParams): string[] {
  const lines: string[] = [];
  const { startup } = params;
  if (startup) {
    lines.push(
      `- Measured at: ${new Date(startup.timestamp).toISOString()}`,
      `- Time to layout ready: ${formatMilliseconds(startup.timeToLayoutReadyInMilliseconds)}, including ${formatMilliseconds(startup.appliedDelayInMilliseconds)} of delays ${params.pluginName} added`,
      `- Plugins measured: ${String(startup.plugins.length)} of ${String(startup.enabledPluginCount)} enabled, ${formatMilliseconds(startup.pluginsTotalInMilliseconds)} in total`
    );
    if (startup.plugins.length > 0) {
      lines.push('- Slowest plugins (load = evaluation + onload):');
      for (const plugin of startup.plugins.slice(0, REPORT_PLUGIN_COUNT)) {
        const label = plugin.name === plugin.id ? plugin.id : `${plugin.name} (${plugin.id})`;
        const split = plugin.evaluationTimeInMilliseconds === null || plugin.onloadTimeInMilliseconds === null
          ? ''
          : ` = ${formatMilliseconds(plugin.evaluationTimeInMilliseconds)} + ${formatMilliseconds(plugin.onloadTimeInMilliseconds)}`;
        const size = plugin.mainJsSizeInBytes === null ? '' : `, main.js ${formatFileSize(plugin.mainJsSizeInBytes)}`;
        const version = plugin.version === '' ? '' : ` ${plugin.version}`;
        lines.push(`  - ${label}${version}: ${formatMilliseconds(plugin.loadTimeInMilliseconds)}${split}${size}`);
      }
      appendMoreLine(lines, startup.plugins.length - REPORT_PLUGIN_COUNT);
    }
    if (startup.cpuProfilePath !== null) {
      // The path names the user's temp folder, so the report says only that the profile exists.
      lines.push('- A CPU profile of this startup was saved in the diagnostics folder.');
    }
    if (startup.pluginsNotMeasured.length > 0) {
      lines.push(`- Loaded before ${params.pluginName}, so not measured: ${startup.pluginsNotMeasured.map((plugin) => plugin.id).join(', ')}`);
    }
  } else if (params.shouldMeasurePluginLoadTimes) {
    lines.push('- Plugin load times are measured from the next startup on: restart Obsidian, then copy the report again.');
  } else {
    lines.push('- Plugin load times are not measured. Turn on Measure plugin load times in the plugin settings, then restart Obsidian.');
  }

  if (params.statistics && params.statistics.length > 0) {
    const startupCount = Math.max(...params.statistics.map((statistics) => statistics.loadTimes.count));
    lines.push(`- Over the recorded startups (up to ${String(startupCount)}), by median load (min / median / max):`);
    for (const statistics of params.statistics.slice(0, REPORT_PLUGIN_COUNT)) {
      const { loadTimes } = statistics;
      lines.push(
        `  - ${formatPluginLabel(statistics.id, params.getPluginName)}: ${formatMilliseconds(loadTimes.min)} / ${formatMilliseconds(loadTimes.median)} / ${formatMilliseconds(loadTimes.max)} over ${String(loadTimes.count)}`
      );
    }
    appendMoreLine(lines, params.statistics.length - REPORT_PLUGIN_COUNT);
  }

  // D1: Obsidian's own span tree is private to its `app.js`, so the report says where to copy it.
  lines.push(
    '- Obsidian\'s own breakdown (vault, workspace, core plugins): Settings > General > the timer button beside Notify if startup takes longer than expected > Copy'
  );
  return lines;
}

function getGroup(match: RegExpExecArray, name: string): string {
  return ensureNonNullable(ensureNonNullable(match.groups)[name]);
}
