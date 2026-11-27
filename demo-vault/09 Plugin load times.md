# Plugin load times

A vault that used to open in a second now takes five, and nothing says which plugin is to blame. Obsidian's own **Debug startup time** setting shows the times once, in a notice that vanishes. `Advanced Debug Mode` measures how long each plugin takes to load, names the slowest ones at startup, and keeps a record of every startup, so you can see when a plugin got slower and compare one startup with the next.

## What it measures

- **Each plugin's own load**: from the moment Obsidian starts loading the plugin until its `onload` has finished. A delay that [07 Plugin load delays](<./07 Plugin load delays.md>) adds before or after a plugin is not counted.
- **The time to layout ready**: from the moment the window started loading until the layout is ready, which is when `onLayoutReady` callbacks run. This one does include the plugin load delays, and the report says by how much.

Obsidian loads plugins one at a time, and only the plugins that load after `Advanced Debug Mode` can be measured. So while the measurement is on, it keeps itself first in `.obsidian/community-plugins.json`, and the report names any plugin that still loaded before it.

## What it reports

- **At startup, a notice** with the time to layout ready, the total of the plugin load times and the three slowest plugins, with a button that opens the full report.
- **The `Show plugin load times` command** opens the report: every plugin of the last startup, slowest first, with its version, its time and its share of the total, and below it each plugin loaded since the startup, newest first.
- **On desktop, a history of startups.** Each measured startup is appended to `startup-history.jsonl`, one JSON object per line, in the same **Diagnostics folder** the memory trail uses ([08 Memory troubleshooting](<./08 Memory troubleshooting.md>)). Left empty, that is `obsidian-advanced-debug-mode/<vault name>` under the system temp folder. A line reads like:

  ```json
  {"appliedDelayInMilliseconds":0,"enabledPluginCount":12,"obsidianVersion":"1.15.1","platform":"windows","plugins":[{"id":"example-plugin","loadTimeInMilliseconds":412.3,"version":"1.0.0"}],"pluginsNotMeasured":[],"pluginsTotalInMilliseconds":980.4,"time":"2026-11-27T09:30:00.000Z","timeToLayoutReadyInMilliseconds":2310.7}
  ```

On mobile there is no history file; the notice and the command still work.

## Try it

1. Turn the measurement on:

   ```code-button
   ---
   caption: Measure plugin load times
   ---
   await require('/demoSetup.ts').changeSettings(app, { shouldMeasurePluginLoadTimes: true });
   ```

   Manual equivalent: open **Settings -> Community plugins -> `Advanced Debug Mode`** and turn **Measure plugin load times** on.

2. Enable any other plugin in **Settings -> Community plugins**, then run **`Advanced Debug Mode`: Show plugin load times** from the command palette: the plugin is listed under **Loaded since the startup**.

3. Reload the app to measure the whole startup, and read the notice.

4. Turn the measurement off again:

   ```code-button
   ---
   caption: Stop measuring plugin load times
   ---
   await require('/demoSetup.ts').changeSettings(app, { shouldMeasurePluginLoadTimes: false });
   ```

   Manual equivalent: turn **Measure plugin load times** off in the plugin's settings.

The settings keys are listed in [06 Settings](<./06 Settings.md>).
