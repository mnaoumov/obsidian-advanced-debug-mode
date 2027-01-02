# Freeze monitor

Typing stutters, a click takes a second to land, and the vault feels slow only some of the time. `Advanced Debug Mode` records every moment Obsidian was too busy to respond, how long it lasted, and what was running, so a freeze that happens now and then leaves a record you can read afterwards.

## What it records

A **freeze** is a frame, or a task where frames are not reported, that kept Obsidian's window busy for at least the **Freeze threshold** (200 ms by default). Obsidian's Chromium reports these as `long-animation-frame` entries; where it does not, the monitor takes `longtask` entries, which give the duration only, and while the window is hidden it measures by itself (see below). For each freeze it keeps:

- **Duration**: how long the frame took.
- **Blocking**: the part of it that blocked input, which is what you feel as a stutter.
- **Attributed to**: whose code ran, as far as Chromium says. Obsidian's own scripts show as **Obsidian**, a script with any other URL shows its URL, and the rest is **Not attributed**.
- **Activity**: the last command run, and whether it was still running at the freeze, such as `command app:reload running 2s` or `command app:reload ended 2s ago (ran 0s)`. An async command runs until the promise it returned settles.

> [!WARNING] Chromium does not attribute plugin code
>
> Chromium does not name the script behind a frame when that script is a plugin's: both of Obsidian's plugin loaders name a plugin's code `plugin:<id>`, and Chromium leaves code under such a URL out of its report. So in the history a freeze caused by a plugin shows as **Not attributed**. The freeze profiler below names the plugin instead.

## While the window is hidden

A hidden window renders no frames, so Chromium reports no `long-animation-frame` for a freeze that starts while Obsidian is minimized or covered by other windows. Since Chromium 151 it reports no `longtask` there either, on purpose. So on desktop the monitor measures by itself: while the window is hidden, and only then, a timer fires every 50 ms, and one that fires late means the window was blocked in between.

Such a freeze shows as **Not attributed**, with the duration and the last command, and its line in the trail says `"entryType":"heartbeat"`. The freeze profiler below works the same in a hidden window, and names the plugin.

- The duration is a lower bound: the freeze was up to 50 ms longer.
- A late timer counts only when Obsidian used the processor meanwhile, so a computer that slept is not a freeze. Neither is a wait that uses next to no processor time, such as one for a slow network drive.
- No freeze is counted twice: one that starts in a visible window is recorded as its frame, even when the window is hidden before it ends.

## Name the plugin behind freezes

On desktop, while the monitor is on, **Name the plugin behind freezes** (on by default) keeps a sampling CPU profile running all the time, in 10-second segments, with a sample every 5 ms. When a segment ends, every run of busy samples at least the **Freeze threshold** long counts as a freeze, and its time is charged:

- **To a plugin**, when its code is on the stack. The innermost plugin on the stack is charged, so a plugin that only wraps another plugin's function is not charged for that function.
- **To Obsidian**, or to **Other scripts**, when no plugin's code is on the stack.
- **To garbage collection**, which runs off any stack. Its time is charged to whoever led the same freeze, and shown apart: `Vault Caretaker 7.4 s, 82% (garbage collection 1.2 s)`. A freeze of garbage collection alone shows as **Garbage collection**.

For each culprit you get the stack it spent the most time in, with function names: that is the "why". Many short freezes count together over the last 60 seconds. Once one culprit has blocked the window for **Notice after blocked seconds** (10 by default) of them, a notice names it, such as `4:25:10 PM: Vault Caretaker blocked the window for 38 of the last 60 s.`, with a **Details** button, an **Open report** button and a **Copy report** button for a bug report. The notice hides by itself after 10 seconds, and never disables anything. It stays while the mouse is over it, and its time does not run while the window is hidden, so you see it when you come back. The details keep what each notice said.

The report is a readable `freeze-report-<time>.md` in the `reports` subfolder of the logs folder ([14 Logs](<./14 Logs.md>)): one file per notice, saved when the notice shows and rewritten as culprits are added to it. So a freeze you did not see happen can still be read, and sent, later. While **Keep logs** is off no report is saved, and the notice has no **Open report** button.

There is only ever one such notice, so a vault left alone does not collect a stack of them. While it is open, each later culprit is added to it and starts its 10 seconds again: the latest first, a line per culprit with the time and the latest measurement, and how many times it was named when that is more than once. It shows the latest five culprits and counts the rest. The same culprit is named again only after **Notice cooldown** (10 minutes by default), whether the notice is still open or already hidden.

On desktop each segment that holds freezes is written to `freeze-trail.jsonl` at once, as an `"entryType":"cpu-profile"` line, so a freeze can be read from outside while the window is still blocked. At most one segment's profile every 5 minutes is also saved beside it as a `freeze-profile-<time>.cpuprofile`, which DevTools opens: **Performance**, **Load profile**. The `Show which plugins blocked the window` command opens the details.

What it costs, measured in the desktop integration test:

- **Sampling**: about 1% of one CPU core, in an idle test vault.
- **Handing a segment over and reading it**: 3 to 4 ms every 10 seconds, with about 300 MB of extra objects in memory. Under 1 ms between two segments goes unrecorded.
- **Starting**: up to about a second once, when the profiler starts, for longer the more memory Obsidian uses. While DevTools is open from the start, each segment pays this again, so segments grow to 50 times what a start took, an hour at most, to keep it near 2% of the time: a start of 3 seconds gives segments of 2.5 minutes. Freezes then reach the trail, the details and the notice only when the segment ends. The details say how long the current one lasts, and it ends within 10 seconds after you close DevTools.

The details show what it costs in your own vault. They keep two numbers apart: the profiler's own time, and the time it waited for the window to finish other code, which costs nothing. A line in the trail has both for its segment, as `profilerOwnTimeInMilliseconds` and `profilerWaitInMilliseconds`, `unrecordedGapInMilliseconds`, the time before the segment that no segment holds, and `hadKeepAlive`, which is `false` for a segment stretched because DevTools was open.

A recording you start with `Record CPU profile` ([11 CPU profile](<./11 CPU profile.md>)) pauses the freeze profiler while it runs; DevTools being open and the allocation sampler do not disturb it.

On iOS and iPadOS the monitor records nothing: Safari's engine reports neither `long-animation-frame` nor `longtask`. Desktop and Android report them.

## Stall capture

Some freezes never end: the window stays white or frozen until Obsidian is restarted, or until the operating system offers to close it. The monitor above reports a freeze only once it is over, and the freeze profiler hands its profile over every 10 seconds from the same blocked window, so neither can say what was running during a freeze that never ends.

**Capture stalls** (off by default, desktop only) can. A small watchdog runs in Obsidian's main process, which stays responsive while the window is frozen, and the window sends it a heartbeat every second. When no heartbeat has come for the **Stall threshold** (30 seconds by default), the watchdog pauses the window's JavaScript for an instant through the debugger, records the call stack that was running, and lets it go on. It does so again every threshold while the freeze lasts, so a stack that never changes shows as such: the same function looping, not a series of slow steps.

Each capture is written to `stall-<time>.json` in the `freezes` subfolder of the logs folder ([14 Logs](<./14 Logs.md>)), with every frame of the stack and the plugin it belongs to, and a line goes to `memory-trail.jsonl` in its `memory` subfolder, beside the memory samples:

```json
{"time":"2026-12-21T08:25:41.012Z","event":"stall: renderer blocked 30 s, capture 1, running plugin vault-caretaker at scanVault (plugin:vault-caretaker:120:9)","entryType":"stall","culprit":{"kind":"plugin","pluginId":"vault-caretaker"},"stallFile":"freezes/stall-2026-12-21T08-25-41.010Z.json"}
```

The plugin named is the innermost one on the stack, so a plugin that only wraps another plugin's function is not named for it. When the window comes back, a `stall ended` line says how long it was blocked. A stall that ends in a crash still leaves its captures on disk, written by the main process.

While the switch is on, the debugger stays attached to the window, because the pause needs it ready before the freeze. Its breakpoints are off, so a `debugger` statement in a plugin does not stop Obsidian.

To try it, turn it on, then run something that keeps the window busy for longer than the threshold; with the threshold at 5 seconds, a 7-second busy loop gives one capture:

```codescript-toolkit-button
---
caption: Turn the stall capture on, with a 5 s threshold
---
await require('/demoSetup.ts').changeSettings(app, { shouldCaptureStalls: true, stallThresholdInSeconds: 5 });
```

Manual equivalent: turn **Capture stalls** on in the plugin's settings, and set **Stall threshold** to 5.

```codescript-toolkit-button
---
caption: Turn the stall capture off
---
await require('/demoSetup.ts').changeSettings(app, { shouldCaptureStalls: false, stallThresholdInSeconds: 30 });
```

### Health file

While **Capture stalls** is on, the same watchdog keeps `health.json` in the logs folder (`obsidian-advanced-debug-mode/<vault name>-<vault id>/health.json` under the system temp folder; **Open logs folder** shows it), whether or not **Keep logs** is on, for a script outside Obsidian that restarts it when it hangs. The main process writes it, every 5 seconds and at once when the window freezes or comes back, so it keeps moving while the window is frozen:

```json
{
  "time": "2026-12-22T08:25:45.010Z",
  "stuck": true,
  "heartbeatAgeInMilliseconds": 34010,
  "lastHeartbeat": "2026-12-22T08:25:11.000Z",
  "stuckThresholdInMilliseconds": 30000,
  "pausedInDebugger": false,
  "stallFile": "freezes/stall-2026-12-22T08-25-41.010Z.json",
  "heap": {
    "heapLimitBytes": 4345298944,
    "time": "2026-12-22T08:25:11.000Z",
    "totalHeapBytes": 1610612736,
    "usedHeapBytes": 1395864371,
    "usedPercent": 32.1
  }
}
```

| Field | Meaning |
| --- | --- |
| `time` | When the file was written. Older than about 15 seconds means nobody is writing it: Obsidian has closed or crashed, so ignore the rest. |
| `stuck` | `true` once the window has sent no heartbeat for the **Stall threshold**, 30 seconds by default. |
| `heartbeatAgeInMilliseconds`, `lastHeartbeat` | How long ago the last heartbeat came, and when. The window sends one every second. |
| `stuckThresholdInMilliseconds` | The threshold `stuck` is judged by. |
| `pausedInDebugger` | `true` while the window is paused on a breakpoint. `stuck` stays `false` then. |
| `stallFile` | The newest `freezes/stall-<time>.json` of the current freeze, relative to the logs folder, with the call stack that was running, or `null`. Always `null` while **Keep logs** is off. |
| `heap` | The heap at the last heartbeat: `time`, `usedHeapBytes`, `totalHeapBytes`, `heapLimitBytes` and `usedPercent`, or `null` before the first one. |

The file is removed when the switch goes off, the plugin unloads or the window reloads. For a script that acts on it:

- **Check `time` first.** A crash of all of Obsidian leaves the last file behind. One older than about 15 seconds says nothing about now.
- **Act on two readings, not one.** After the computer wakes from sleep, a single reading can say `stuck` before the next heartbeat arrives.

## Where it shows

- **The status bar** reads `Freezes: <count>, longest <duration>`. Click it for the history.
- **The `Show freeze history` command** opens the same history: the latest 100 freezes, newest first. Its **Show which plugins blocked the window** button, there while the freeze profiler runs, opens the details that name the plugins.
- **The `Show which plugins blocked the window` command** opens what the freeze profiler found (desktop only).
- **On desktop, a trail.** Each freeze is appended to `freeze-trail.jsonl`, one JSON object per line, in the `freezes` subfolder of the logs folder ([14 Logs](<./14 Logs.md>)). A line reads like:

  ```json
  {"time":"2026-12-08T12:00:00.000Z","durationInMilliseconds":412.3,"blockingDurationInMilliseconds":362.3,"entryType":"long-animation-frame","activity":"command editor:toggle-bold 0s ago","attributions":[{"source":"Not attributed","durationInMilliseconds":412.3,"invoker":""}]}
  ```

## Try it

1. Turn the monitor on:

   ```codescript-toolkit-button
   ---
   caption: Turn the freeze monitor on
   ---
   await require('/demoSetup.ts').changeSettings(app, { shouldMonitorFreezes: true });
   ```

   Manual equivalent: open **Settings -> Community plugins -> `Advanced Debug Mode`**, and turn **Monitor freezes** on.

2. Freeze Obsidian for half a second:

   ```codescript-toolkit-button
   ---
   caption: Freeze for 500 ms
   ---
   const end = performance.now() + 500;
   while (performance.now() < end) {
     // Keep the window busy.
   }
   ```

3. Watch the status bar count the freeze, and click it to see the history.

4. Turn the monitor off again:

   ```codescript-toolkit-button
   ---
   caption: Turn the freeze monitor off
   ---
   await require('/demoSetup.ts').changeSettings(app, { shouldMonitorFreezes: false });
   ```

   Manual equivalent: turn **Monitor freezes** off in the plugin's settings.

The settings keys are listed in [06 Settings](<./06 Settings.md>).
