# Settings

Open **Settings -> Community plugins -> `Advanced Debug Mode`** to configure the plugin. Each option below lists the setting key stored in the plugin's `data.json`.

## Long stack traces

- `shouldIncludeLongStackTraces`
  - master switch for the [02 Long stack traces](<./02 Long stack traces.md>) feature (on by default). Turn it off to fall back to the engine's native short traces.
- `stackTraceLimit`
  - the maximum number of frames kept in a stitched trace (100 by default). Raise it for very deep async chains, lower it to keep the console tidy.
- `shouldIncludeInternalStackFrames`
  - include Obsidian/Electron-internal frames in the trace. Off keeps traces focused on your code; on shows the complete picture.
- `shouldIncludeAsyncLongStackTraces`
  - also stitch `async`/`await` boundaries, as described in [03 Async long stack traces](<./03 Async long stack traces.md>). Off by default because it is desktop-only and disables console autocompletion while active.

## Long running tasks

- `shouldTimeoutLongRunningTasks`
  - keep Obsidian's safety timeouts on for normal use, or turn it off before a debugging session so tasks are not aborted while you sit on a breakpoint. See [04 Long running tasks](<./04 Long running tasks.md>).
- `shouldIncludeTimedOutTasksDetails`
  - when a task does time out, print extra diagnostic details about it to the console.
- `failedQueuedOperationLogLevel`
  - `Off` (the default), `Debug`, `Warning` or `Error`: the console method that logs an error thrown by a queued file-system adapter operation, with the operation and the error. The error still reaches the code that queued it, which usually handles it, so it is not logged by default. `Debug` logs under the `advanced-debug-mode:failed-queued-operations` debug namespace, so it shows only with this plugin's debug messages on and the console at the Verbose level.

## DevTools

See [05 More debug tools](<./05 More debug tools.md>). Desktop only.

- `shouldOpenDevToolsOnLoad`
  - open Obsidian's DevTools when the plugin loads, and in each pop-out window as it opens (off by default).
- `devToolsPanel`
  - the panel those opens land on: `Default` (the panel used last, the default), `Elements`, `Console`, `Sources`, `Network`, `Performance`, `Memory` or `Application`.
- `shouldCloseDevToolsOnUnload`
  - close DevTools in every window when the plugin unloads (off by default).

## Load order

See [05 More debug tools](<./05 More debug tools.md>), section **Load first**.

- `shouldLoadFirst`
  - keep the plugin first in `.obsidian/community-plugins.json`, so it loads before every other plugin from the next start (off by default). Turning it off leaves the order as it is.

## Debug switches

- `debugSwitches`
  - the debug switches described in [04 Long running tasks](<./04 Long running tasks.md>) that are not at their default, keyed by switch id, such as `{ "typescript-lib:terminate-on-timeout": false }`. The **Debug switches** section lists every switch registered by any library or plugin as a toggle; turning one back to its default removes its entry. A notice names every switch away from its default when the plugin loads, and disabling the plugin puts them all back to their defaults.

## Plugin load delays

See [07 Plugin load delays](<./07 Plugin load delays.md>). All delays are in milliseconds, and none runs while the switch is off.

- `shouldDelayPluginLoading`
  - the switch (off by default). While it is on, the plugin keeps itself first in the load order.
- `defaultPluginLoadDelayInMilliseconds`
  - the delay for every plugin not listed in `pluginLoadDelaysInMilliseconds` (0 by default).
- `pluginLoadDelaysInMilliseconds`
  - a delay per plugin id, such as `{ "my-plugin": 2000, "other-plugin": 0 }`. A `0` leaves that plugin out of the default delay.
- `pluginLoadDelayJitterInMilliseconds`
  - up to this much, picked at random, added to each plugin's delay.
- `pluginLoadDelayMode`
  - `Async` yields while waiting, `Sync` blocks the app.
- `pluginLoadDelayPosition`
  - `BeforeOnload` or `AfterOnload`: whether a plugin's delay runs before it loads or after.
- `metadataCacheInitializeDelayInMilliseconds`
  - at startup, the delay before the metadata cache starts its first resolve.
- `layoutLoadDelayInMilliseconds`
  - at startup, the delay before the layout loads and becomes ready.

## Memory troubleshooting

See [08 Memory troubleshooting](<./08 Memory troubleshooting.md>). Desktop only, and nothing is sampled while the switch is off.

- `shouldMonitorMemory`
  - the switch (off by default): the status bar readout, the trail, the warnings and the automatic snapshot.
- `memorySampleIntervalInSeconds`
  - how often the heap is sampled (10 by default).
- `memoryWarningThresholdInPercent`
  - the share of the heap limit that shows a warning (70 by default). It must be below the critical threshold.
- `memoryCriticalThresholdInPercent`
  - the share of the heap limit that shows a crash warning and can write a snapshot (90 by default).
- `shouldWriteMemoryTrail`
  - whether every sample is appended to `memory-trail.jsonl` (on by default, while the switch is on).
- `memoryTrailMaxSizeInMegabytes`
  - past this size the trail is renamed to `memory-trail.jsonl.1` and started again (10 by default).
- `shouldWriteHeapSnapshotOnCritical`
  - whether the critical threshold writes a heap snapshot, once per session, when the heap has headroom for it (off by default).
- `shouldSampleAllocations`
  - whether Chromium's sampling heap profiler runs, and writes an allocation profile at the thresholds, in place of a snapshot that does not fit and on command (off by default).
- `memoryDiagnosticsFolder`
  - the absolute folder for the memory trail, the snapshots, the startup history of the plugin load times, the freeze trail, the stall captures, the health file and the CPU profiles. Empty means `obsidian-advanced-debug-mode/<vault name>` under the system temp folder.

## Plugin load times

See [09 Plugin load times](<./09 Plugin load times.md>).

- `shouldMeasurePluginLoadTimes`
  - the switch (off by default): times each plugin's load, reports the startup, and on desktop appends each startup to `startup-history.jsonl`. While it is on, this plugin keeps itself first in the load order.

## Freeze monitor

See [10 Freeze monitor](<./10 Freeze monitor.md>).

- `shouldMonitorFreezes`
  - the switch (off by default): records every frame or task past the threshold, with the status bar readout and the history. A freeze of a hidden window is recorded from its long task, where Chromium reports one; the newest Obsidian installers do not.
- `freezeThresholdInMilliseconds`
  - how long a frame or task must take to count as a freeze (200 by default, 50 or more).
- `shouldWriteFreezeTrail`
  - whether every freeze is appended to `freeze-trail.jsonl` in the diagnostics folder (on by default, desktop only).
- `shouldProfileFreezes`
  - whether a sampling CPU profile runs all the time while the monitor is on, to name the plugin behind each freeze (on by default, desktop only).
- `freezeNoticeBlockedSeconds`
  - how many seconds of the last 60 one culprit must block the window before a notice names it (10 by default).
- `freezeNoticeCooldownInMinutes`
  - how many minutes pass before the same culprit is named again, in a new notice or in the open one (10 by default).

## Stall capture

See [10 Freeze monitor](<./10 Freeze monitor.md#stall-capture>).

- `shouldCaptureStalls`
  - the switch (off by default, desktop only): a watchdog in Electron's main process captures the JavaScript stack of a window frozen for the threshold, every threshold while it lasts, into `stall-<time>.json` and `memory-trail.jsonl` in the diagnostics folder. It also keeps `health.json` there, which tells a script outside Obsidian whether the window is stuck.
- `stallThresholdInSeconds`
  - how long the window must stay frozen to count as a stall (30 by default, a whole number, 5 or more).

## CPU profile

See [11 CPU profile](<./11 CPU profile.md>).

- `cpuProfileDurationInSeconds`
  - how long `Record CPU profile` records unless it is stopped early (10 by default, greater than 0, desktop only).
- `shouldProfileNextStartup`
  - set by `Profile the next startup`: the next desktop startup records a CPU profile from this plugin's load to layout ready, and turns this off again (off by default).

## Commands in the command palette

The last sections of the settings tab have a switch for each command of this plugin, the community commands `Report a bug`, `Request a feature` and `Start a discussion` included. They are stored under `__obsidianLib.commandSwitches`:

- `hiddenPaletteCommandIds`
  - the commands taken out of the command palette, whose hotkeys do nothing meanwhile. Empty by default. **Hide all in palette** takes every command out, and **Reset** brings them back.

Change any of these and reproduce the matching scenario to watch the behavior update.

## Try the trace settings against the Run button

The quickest loop is: press a button here, then re-run the thrower in [02 Long stack traces](<./02 Long stack traces.md>) and read the console.

```code-button
---
caption: Short native traces (long stack traces off)
---
await require('/demoSetup.ts').changeSettings(app, { shouldIncludeLongStackTraces: false });
```

```code-button
---
caption: Long stack traces on (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldIncludeLongStackTraces: true });
```

```code-button
---
caption: Show Obsidian and Electron internal frames too
---
await require('/demoSetup.ts').changeSettings(app, { shouldIncludeInternalStackFrames: true });
```

```code-button
---
caption: Cap traces at 20 frames
---
await require('/demoSetup.ts').changeSettings(app, { stackTraceLimit: 20 });
```

```code-button
---
caption: Restore every default on this page
---
await require('/demoSetup.ts').changeSettings(app, { failedQueuedOperationLogLevel: 'Off', shouldIncludeAsyncLongStackTraces: false, shouldIncludeInternalStackFrames: false, shouldIncludeLongStackTraces: true, shouldIncludeTimedOutTasksDetails: true, shouldTimeoutLongRunningTasks: true, stackTraceLimit: 100, debugSwitches: {} });
```

Manual equivalent for all of them: change the matching control in **Settings -> Community plugins -> `Advanced Debug Mode`**.
