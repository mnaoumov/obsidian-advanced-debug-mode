# Freeze monitor

Typing stutters, a click takes a second to land, and the vault feels slow only some of the time. `Advanced Debug Mode` records every moment Obsidian was too busy to respond, how long it lasted, and what was running, so a freeze that happens now and then leaves a record you can read afterwards.

## What it records

A **freeze** is a frame, or a task where frames are not reported, that kept Obsidian's window busy for at least the **Freeze threshold** (200 ms by default). Obsidian's Chromium reports these as `long-animation-frame` entries; where it does not, the monitor falls back to `longtask` entries, which give the duration only. For each freeze it keeps:

- **Duration**: how long the frame took.
- **Blocking**: the part of it that blocked input, which is what you feel as a stutter.
- **Attributed to**: whose code ran, as far as Chromium says. Obsidian's own scripts show as **Obsidian**, a script with any other URL shows its URL, and the rest is **Not attributed**.
- **Activity**: the last command run, and how long before the freeze, such as `command app:reload 2s ago`.

> [!WARNING] Plugin code is not attributed
>
> Chromium does not name the script behind a frame when that script is a plugin's: both of Obsidian's plugin loaders name a plugin's code `plugin:<id>`, and Chromium leaves code under such a URL out of its report. So a freeze caused by a plugin shows as **Not attributed**. Read it beside the **Activity**, or run `Record CPU profile` while you reproduce it, which sums the CPU time per plugin ([11 CPU profile](<./11 CPU profile.md>)).

On iOS and iPadOS the monitor records nothing: Safari's engine reports neither `long-animation-frame` nor `longtask`. Desktop and Android report them.

## Where it shows

- **The status bar** reads `Freezes: <count>, longest <duration>`. Click it for the history.
- **The `Show freeze history` command** opens the same history: the latest 100 freezes, newest first.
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
