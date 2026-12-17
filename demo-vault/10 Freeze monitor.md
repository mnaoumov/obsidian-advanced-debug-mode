# Freeze monitor

Typing stutters, a click takes a second to land, and the vault feels slow only some of the time. `Advanced Debug Mode` records every moment Obsidian was too busy to respond, how long it lasted, and what was running, so a freeze that happens now and then leaves a record you can read afterwards.

## What it records

A **freeze** is a frame, or a task where frames are not reported, that kept Obsidian's window busy for at least the **Freeze threshold** (200 ms by default). Obsidian's Chromium reports these as `long-animation-frame` entries; where it does not, the monitor falls back to `longtask` entries, which give the duration only. For each freeze it keeps:

- **Duration**: how long the frame took.
- **Blocking**: the part of it that blocked input, which is what you feel as a stutter.
- **Attributed to**: whose code ran, as far as Chromium says. Obsidian's own scripts show as **Obsidian**, a script with any other URL shows its URL, and the rest is **Not attributed**.
- **Activity**: the last command run, and whether it was still running at the freeze, such as `command app:reload running 2s` or `command app:reload ended 2s ago (ran 0s)`. An async command runs until the promise it returned settles.

> [!WARNING] Chromium does not attribute plugin code
>
> Chromium does not name the script behind a frame when that script is a plugin's: both of Obsidian's plugin loaders name a plugin's code `plugin:<id>`, and Chromium leaves code under such a URL out of its report. So in the history a freeze caused by a plugin shows as **Not attributed**. The freeze profiler below names the plugin instead.

## Name the plugin behind freezes

On desktop, while the monitor is on, **Name the plugin behind freezes** (on by default) keeps a sampling CPU profile running all the time, in 10-second segments, with a sample every 5 ms. When a segment ends, every run of busy samples at least the **Freeze threshold** long counts as a freeze, and its time is charged:

- **To a plugin**, when its code is on the stack. The innermost plugin on the stack is charged, so a plugin that only wraps another plugin's function is not charged for that function.
- **To Obsidian**, or to **Other scripts**, when no plugin's code is on the stack.
- **To garbage collection**, which runs off any stack. Its time is charged to whoever led the same freeze, and shown apart: `Vault Caretaker 7.4 s, 82% (garbage collection 1.2 s)`. A freeze of garbage collection alone shows as **Garbage collection**.

For each culprit you get the stack it spent the most time in, with function names: that is the "why". Many short freezes count together over the last 60 seconds. Once one culprit has blocked the window for **Notice after blocked seconds** (10 by default) of them, a notice names it, such as `Vault Caretaker blocked the window for 38 of the last 60 s.`, with a **Details** button and a **Copy report** button for a bug report. The notice stays until you close it, does not come back for the same culprit within **Notice cooldown** (10 minutes by default), and never disables anything.

On desktop each segment that holds freezes is written to `freeze-trail.jsonl` at once, as an `"entryType":"cpu-profile"` line, so a freeze can be read from outside while the window is still blocked. At most one segment's profile every 5 minutes is also saved beside it as a `freeze-profile-<time>.cpuprofile`, which DevTools opens: **Performance**, **Load profile**. The `Show which plugins blocked the window` command opens the details.

What it costs, measured in the desktop integration test (an idle test vault, 30 s each way, on a busy machine): between 0.3% and 2.5% of one CPU core more than with the profiler off. Handing a segment over and reading it takes tens of milliseconds when the machine is free. The details show the cost measured in your own vault.

A recording you start with `Record CPU profile` ([11 CPU profile](<./11 CPU profile.md>)) pauses the freeze profiler while it runs; DevTools being open and the allocation sampler do not disturb it.

On iOS and iPadOS the monitor records nothing: Safari's engine reports neither `long-animation-frame` nor `longtask`. Desktop and Android report them.

## Where it shows

- **The status bar** reads `Freezes: <count>, longest <duration>`. Click it for the history.
- **The `Show freeze history` command** opens the same history: the latest 100 freezes, newest first.
- **The `Show which plugins blocked the window` command** opens what the freeze profiler found (desktop only).
- **On desktop, a trail.** Each freeze is appended to `freeze-trail.jsonl`, one JSON object per line, in the same **Diagnostics folder** the memory trail uses ([08 Memory troubleshooting](<./08 Memory troubleshooting.md>)). A line reads like:

  ```json
  {"time":"2026-12-08T12:00:00.000Z","durationInMilliseconds":412.3,"blockingDurationInMilliseconds":362.3,"entryType":"long-animation-frame","activity":"command editor:toggle-bold 0s ago","attributions":[{"source":"Not attributed","durationInMilliseconds":412.3,"invoker":""}]}
  ```

## Try it

1. Turn the monitor on:

   ```code-button
   ---
   caption: Turn the freeze monitor on
   ---
   await require('/demoSetup.ts').changeSettings(app, { shouldMonitorFreezes: true });
   ```

   Manual equivalent: open **Settings -> Community plugins -> `Advanced Debug Mode`**, and turn **Monitor freezes** on.

2. Freeze Obsidian for half a second:

   ```code-button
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

   ```code-button
   ---
   caption: Turn the freeze monitor off
   ---
   await require('/demoSetup.ts').changeSettings(app, { shouldMonitorFreezes: false });
   ```

   Manual equivalent: turn **Monitor freezes** off in the plugin's settings.

The settings keys are listed in [06 Settings](<./06 Settings.md>).
