# CPU profile

A plugin's load time swings from 200 ms to 3 s, or a command is slow only in your vault. DevTools can record a CPU profile, but it lists thousands of functions and leaves you to work out which plugin they belong to. `Advanced Debug Mode` records the same profile and sums its CPU time per plugin, so the first question, whose code was busy, has a one-table answer. Desktop only.

## Record one

1. Run the **`Record CPU profile`** command. A notice says the recording has started, with a **Stop now** button.
2. Do the slow thing now: open the note, run the command, type into the editor.
3. The recording stops after the **CPU profile duration** (10 s by default), when you click **Stop now**, or when you run **`Stop recording the CPU profile`**.

A modal then shows where the CPU time went, and **`Show the last CPU profile`** opens it again later.

## Profile the next startup

A slow startup is over before you could run a command. **`Profile the next startup`** (or the **Desktop: Profile the next startup** switch in the **CPU profile** settings group) arms a recording for the next start of the app:

1. Run **`Profile the next startup`**. A notice offers **Reload**, and from now on `Advanced Debug Mode` loads first, so every other plugin loads inside the recording.
2. Reload the app. The recording starts in this plugin's `onload`, before the next plugin loads, and stops at layout ready (or after 2 minutes, whichever is first).
3. A notice names the busiest plugins by self time, with a **Show** button that opens the table, titled **Startup CPU profile**. **`Show the last CPU profile`** opens it again.

The recording then turns itself off, so the startup after it is not profiled. **`Cancel profiling the next startup`** turns it off before that. The profile is saved as `startup-cpu-profile-<time>.cpuprofile` in the `startup` subfolder of the logs folder, the startup is measured even with the plugin load times switched off, and its line in `startup-history.jsonl` names the profile in `cpuProfilePath` ([09 Plugin load times](<./09 Plugin load times.md>)). The plugins that loaded before `Advanced Debug Mode` are not in the profile; the notice at startup names them.

On mobile the command is not offered. If the settings are synced, the phone leaves the recording armed for the desktop app.

## What the table says

Each row is a plugin, **Obsidian** (the app's own scripts), **Garbage collection**, **Browser and V8 internals**, or **Other scripts** (any other URL). Idle time is left out of the rows and given in the line above the table.

- **Self time** is the time spent in that row's own code. A built-in function such as `performance.now()` or a file-system call has no script of its own, so its time goes to the plugin or script that called it.
- **Share of busy time** is that self time out of all the time the renderer was not idle.
- **Total time**, for a plugin, is the time with any of its functions anywhere on the stack. It includes the Obsidian code and the other plugins' code it called, so the totals can add up to more than the busy time. A plugin with a large total time and a small self time spends its time in calls it makes, for example to the vault.

A plugin is recognized by its script's URL: Obsidian's desktop loader serves it from `app://obsidian.md/_plugin/<hash>/<folder>?id=<plugin id>`, and its fallback loader names it `plugin:<plugin id>`.

## The profile on disk

Every recording is saved as `cpu-profile-<time>.cpuprofile` in the `cpu-profiles` subfolder of the logs folder ([14 Logs](<./14 Logs.md>)). To see every call, open DevTools, go to the **Performance** panel, and use **Load profile**. The modal names the file.

The profile is recorded through the renderer's DevTools protocol debugger. It works with DevTools open or closed, and it shares the debugger with the allocation sampler of the memory troubleshooting, so either can run while the other does.

## Try it

1. Record a profile:

   ```codescript-toolkit-button
   ---
   caption: Record CPU profile
   ---
   app.commands.executeCommandById('advanced-debug-mode:record-cpu-profile');
   ```

   Manual equivalent: open the command palette and run `Advanced Debug Mode: Record CPU profile`.

2. While it records, keep Obsidian busy for a second:

   ```codescript-toolkit-button
   ---
   caption: Busy for 1 s
   ---
   const end = performance.now() + 1000;
   while (performance.now() < end) {
     // Keep the window busy.
   }
   ```

3. Click **Stop now** in the notice, or wait for the recording to end, and find the busy second in the table: on the row of the script that evaluated the button's code.

The setting key is listed in [06 Settings](<./06 Settings.md>).
