# Startup bisect

Your vault takes three seconds to open on some days and one on others, and the load times ([09 Plugin load times](<./09 Plugin load times.md>)) do not single out a plugin: the slowness may come from a plugin that slows Obsidian's own startup work, or from the time a plugin spends after its `onload`. The usual answer is to disable half of the plugins, restart, and repeat by hand, then remember which plugins were on. `Start startup bisect` does those restarts for you and puts your plugins back afterwards.

## How it works

1. **You pick the suspects and a threshold.** The start window lists every enabled plugin but `Advanced Debug Mode`, all checked, and shows the time to layout ready of the current startup. A startup at or over the threshold counts as slow. The default is three quarters of the current startup, so start the bisect right after a slow one.
2. **Each restart disables half of the remaining suspects.** Every other plugin stays enabled. At layout ready the bisect measures the time from the window starting to load until the layout is ready, without the delays of [07 Plugin load delays](<./07 Plugin load delays.md>). A slow startup clears the suspects it disabled; a fast one keeps only those. A notice says what was measured and reloads the app after 5 seconds; it has **Reload now** and **Cancel bisect** buttons.
3. **The last suspect is confirmed.** A startup with only that plugin disabled must be fast, and some startup with it enabled, the one you started from included, must have been slow. Then it is reported as the culprit. Otherwise the result says which half failed: a startup that stays slow without it means the slowness needs more than one plugin together, a plugin you left out of the suspects, or the vault itself; no slow startup at all means the slowness did not come back.
4. **Your plugins come back.** When the bisect finishes, or when you cancel it, the plugins enabled before it are enabled again, in their order, and loaded at once, with no restart.

With 16 suspects the bisect takes at most 5 restarts. The result window lists every startup with the plugins it disabled, the time to layout ready with the culprit and without it, and the culprit's own load time when **Measure plugin load times** is on.

The bisect state is kept in the vault's local storage, per device, so a vault synced to another device does not start bisecting there. If the plugins enabled at a startup are not the ones the bisect set, because you enabled or disabled one in between, the bisect cancels itself and restores the original set.

The bisect finds a slowness that comes back on every startup. One that comes and goes needs a threshold well between a fast and a slow startup, and even then a fast startup on a slow day sends the bisect down the wrong half; the result's table shows when that happened.

## Try it

1. Open the start window:

   ```codescript-toolkit-button
   ---
   caption: Start startup bisect
   ---
   app.commands.executeCommandById('advanced-debug-mode:start-startup-bisect');
   ```

   Manual equivalent: open the command palette and run `Advanced Debug Mode: Start startup bisect`. Pick the suspects and the threshold, then select **Start**. The app reloads by itself until the bisect finishes.

2. Stop a bisect early and get your plugins back:

   ```codescript-toolkit-button
   ---
   caption: Cancel startup bisect
   ---
   app.commands.executeCommandById('advanced-debug-mode:cancel-startup-bisect');
   ```

   Manual equivalent: run `Advanced Debug Mode: Cancel startup bisect`, or select **Cancel bisect** in the notice.

3. Read the last result again with `Advanced Debug Mode: Show startup bisect result`.

The commands work on desktop and mobile.
