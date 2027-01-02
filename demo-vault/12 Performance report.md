# Performance report

A plugin author asks why Obsidian is slow for you, and the answer is spread over five places: versions, the plugin list, the startup, the freezes and the memory. The `Copy performance report` command puts all of it into one plain-text block on the clipboard, ready to paste into an issue or a chat thread.

## What it holds

- **Environment**: the plugin's version, Obsidian's version and its installer's, the platform, the operating system, the runtime and the device, and every other loaded plugin with its version.
- **Startup**: the last measured startup ([09 Plugin load times](<./09 Plugin load times.md>)), the 10 slowest plugins with each load split into evaluating its `main.js` and running its `onload`, and the 10 slowest by median over the recorded startups (desktop). Each list counts what it left out.
- **Freezes**: how many the freeze monitor recorded this session and the 5 longest ([10 Freeze monitor](<./10 Freeze monitor.md>)), and on desktop the plugins the freeze profiler charged over the last minute and its 5 worst segments.
- **Memory**: the heap against its limit, from the memory monitor's latest sample with its growth rate when the monitor runs ([08 Memory troubleshooting](<./08 Memory troubleshooting.md>)), else from Chromium's own reading. iOS reports no heap.

A section that has nothing to show says why, and which setting turns it on.

## What it leaves out

The report names plugins by name, id and version, and nothing of your vault:

- No note, folder or file name, and no path: a startup CPU profile is mentioned, not located.
- A command id that is not a plain `<plugin>:<command>` keeps only its plugin, because some plugins name their commands after files, such as `command from templater-obsidian 2s ago`.
- A script that is neither Obsidian's nor a plugin's shows as `another script`, without its URL, and no call stack is copied.

Obsidian's own startup breakdown (the vault, the workspace and the core plugins) is private to Obsidian, so the report says where to copy it: **Settings -> General**, the timer button beside **Notify if startup takes longer than expected**, then **Copy** in the **Startup time** window.

## Try it

1. Copy the report:

   ```codescript-toolkit-button
   ---
   caption: Copy performance report
   ---
   app.commands.executeCommandById('advanced-debug-mode:copy-performance-report');
   ```

   Manual equivalent: open the command palette and run `Advanced Debug Mode: Copy performance report`.

2. Paste it anywhere to read it. It starts like this:

   ```text
   Performance report (Advanced Debug Mode)
   Generated: 2026-12-15T19:59:36.708Z

   Environment
   - Plugin: `advanced-debug-mode` 1.18.0
   - Obsidian: 1.16.1 (installer 1.15.1)
   - Platform: Windows
   ...
   ```

The command works on desktop and mobile.
