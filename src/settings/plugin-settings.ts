import { DevToolsPanel } from '../dev-tools/native-dev-tools.ts';

// The console method that logs an error thrown by a queued file-system adapter operation, if any.
export enum FailedQueuedOperationLogLevel {
  Debug = 'Debug',
  Error = 'Error',
  Off = 'Off',
  Warning = 'Warning'
}

export enum PluginLoadDelayMode {
  // `await sleep(ms)`: the startup waits, but timers and work that earlier plugins started keep running.
  Async = 'Async',
  // A busy-wait that blocks the renderer, so nothing else runs.
  Sync = 'Sync'
}

export enum PluginLoadDelayPosition {
  AfterOnload = 'AfterOnload',
  BeforeOnload = 'BeforeOnload'
}

export class PluginSettings {
  // How long `Record CPU profile` records, unless stopped early.
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public cpuProfileDurationInSeconds = 10;
  // The `@mnaoumov/typescript-lib` debug switches that are not at their default, keyed by switch id.
  public debugSwitches: Record<string, boolean> = {};
  public defaultPluginLoadDelayInMilliseconds = 0;
  // The panel `shouldOpenDevToolsOnLoad` opens DevTools on.
  public devToolsPanel = DevToolsPanel.Default;
  public failedQueuedOperationLogLevel = FailedQueuedOperationLogLevel.Off;
  // The freeze profiler names a culprit in a notice once it has blocked the window this long over the last minute.
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public freezeNoticeBlockedSeconds = 10;
  // A notice for the same culprit does not come back within this while.
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public freezeNoticeCooldownInMinutes = 10;
  // A frame or task at least this long counts as a freeze. Chromium reports nothing under 50 ms.
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public freezeThresholdInMilliseconds = 200;
  public layoutLoadDelayInMilliseconds = 0;
  // A log the plugin wrote by itself is deleted once it is this old.
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public logsMaxAgeInDays = 14;
  // Over this, the oldest logs the plugin wrote by itself are deleted.
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public logsMaxSizeInMegabytes = 100;
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public memoryCriticalThresholdInPercent = 90;
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public memorySampleIntervalInSeconds = 10;
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public memoryWarningThresholdInPercent = 70;
  public metadataCacheInitializeDelayInMilliseconds = 0;
  public pluginLoadDelayJitterInMilliseconds = 0;
  public pluginLoadDelayMode = PluginLoadDelayMode.Async;
  public pluginLoadDelayPosition = PluginLoadDelayPosition.BeforeOnload;
  // Overrides `defaultPluginLoadDelayInMilliseconds`, keyed by plugin id.
  public pluginLoadDelaysInMilliseconds: Record<string, number> = {};
  // Off by default: it keeps the renderer's debugger attached with its Debugger domain enabled, so a stall can be paused.
  public shouldCaptureStalls = false;
  public shouldCloseDevToolsOnUnload = false;
  public shouldDelayPluginLoading = false;
  public shouldIncludeAsyncLongStackTraces = false;
  public shouldIncludeInternalStackFrames = false;
  public shouldIncludeLongStackTraces = true;
  public shouldIncludeTimedOutTasksDetails = true;
  // Everything the plugin writes to disk by itself. On by default: the monitors behind it are off by default, and a crash
  // can only be explained by a log written before it.
  public shouldKeepLogs = true;
  // Off by default: it moves this plugin first in `community-plugins.json`, a change the user opts into.
  public shouldLoadFirst = false;
  // Off by default: measuring keeps this plugin first in `community-plugins.json`, a change the user opts into.
  public shouldMeasurePluginLoadTimes = false;
  public shouldMonitorFreezes = false;
  public shouldMonitorMemory = false;
  public shouldOpenDevToolsOnLoad = false;
  // On by default, but only while `shouldMonitorFreezes` is on: a rolling CPU profile that names the plugin behind each freeze.
  public shouldProfileFreezes = true;
  // Armed by `Profile the next startup`: the next desktop startup records a CPU profile from this plugin's load to layout
  // ready, and turns it off again.
  public shouldProfileNextStartup = false;
  // Off by default: it keeps Chromium's sampling heap profiler running, which costs a little time on every allocation it samples.
  public shouldSampleAllocations = false;
  public shouldTimeoutLongRunningTasks = true;
  public shouldWriteHeapSnapshotOnCritical = false;
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public stackTraceLimit = 100;
  // A renderer that sends no heartbeat for this long is stalled, and its stack is captured every as long while it lasts.
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public stallThresholdInSeconds = 30;
  // A trail over this is renamed to its one backup and started again.
  // eslint-disable-next-line no-magic-numbers -- Magic numbers are OK in settings.
  public trailMaxSizeInMegabytes = 10;
}
