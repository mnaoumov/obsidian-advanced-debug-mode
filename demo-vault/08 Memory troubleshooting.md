# Memory troubleshooting

When Obsidian's window suddenly goes blank, white or grey, while DevTools says it was disconnected from the page, the renderer has usually run out of JavaScript heap. V8 has a fixed heap limit, and once a full garbage collection frees nothing below it, the renderer dies. Everything in memory dies with it, the console included, so there is nothing left to read afterwards.

`Advanced Debug Mode` keeps the evidence outside the renderer. Everything here is desktop only, because it needs Node.js, and everything is off until you turn it on.

## What it does

- **A status bar readout** of the used heap against its limit, such as `Heap 1.20 GB / 4.00 GB (30%)`. It turns yellow at the warning threshold and red at the critical one. Click it for the history.
- **A trail that survives a crash.** Every sample is appended to `memory-trail.jsonl`, one JSON object per line, together with the last command and what the vault went through since the previous sample (see **Reading the trail** below). The line is written synchronously, so the minutes before a crash are on disk when the window goes blank. Past its size limit the file is renamed to `memory-trail.jsonl.1` and started again.
- **A warning** at the warning threshold (70% by default): a notice, and a console message with the heap spaces by size, the heap growth per minute and the last command.
- **A heap snapshot at the critical threshold** (90% by default), when you turn that on: written once per session, and only when it fits (see **When a snapshot is skipped** below).
- **An allocation sampler**, when you turn on **Sample allocations**. It keeps Chromium's sampling heap profiler running, garbage included, and writes what it recorded as an `allocations-<time>-<reason>.heapprofile`: at the warning and critical thresholds (at most every 5 minutes), in place of a snapshot that would not fit, and on the `Write allocation profile now` command. The trail line names the plugins that allocated the most, with their share. That is what a heap that swings up and down by a gigabyte needs, since a snapshot only shows what is still held. When one plugin allocated at least half of what was sampled, a notice names it, such as `Busy Plugin allocated 64% (812 MB) of the memory sampled over the last 14 min.`, with a `Disable Busy Plugin` button. The notice stays until you close it, and nothing is disabled unless you press the button. A plugin disabled this way stays off after a restart: turn it back on in **Settings -> Community plugins**. While the sampler is off, the warning and critical notices say to turn it on.
- **Commands**: `Take heap snapshot now`, `Write allocation profile now`, `Show memory history` and `Force garbage collection`. `Write allocation profile now` is offered only while the sampler runs, and `Force garbage collection` only when garbage collection is exposed (see below).

The trail, the snapshots and the allocation profiles go to the `memory` subfolder of the logs folder ([14 Logs](<./14 Logs.md>)), which is under the system temp folder. That keeps a snapshot of several gigabytes out of the vault and out of whatever syncs it. While **Keep logs** is off, only what you ask for by a command is written.

## Try it

1. Turn the monitor on, sampling every 2 seconds:

   ```codescript-toolkit-button
   ---
   caption: Turn the memory monitor on
   ---
   await require('/demoSetup.ts').changeSettings(app, { memorySampleIntervalInSeconds: 2, shouldMonitorMemory: true });
   ```

   Manual equivalent: open **Settings -> Community plugins -> `Advanced Debug Mode`**, and turn **Desktop: Monitor memory** on.

2. Watch the readout in the status bar, and click it to see the history.

3. Run `Advanced Debug Mode: Take heap snapshot now` from the command palette. Obsidian stops responding while the snapshot is written; a notice then names the file.

4. Turn the monitor off again:

   ```codescript-toolkit-button
   ---
   caption: Turn the memory monitor off
   ---
   await require('/demoSetup.ts').changeSettings(app, { memorySampleIntervalInSeconds: 10, shouldMonitorMemory: false });
   ```

## Reading the trail

Each line of `memory-trail.jsonl` is one sample. Besides the heap figures, two fields say what was going on:

- `activity` is the last command run from the command palette or a hotkey, and whether it still runs: `command <id> running 42s` while its work is under way, and `command <id> ended 300s ago (ran 80s)` once it is done. An async command counts as running until the promise it returned settles. Work a command starts and does not wait for, such as a timer it sets, is not part of its run. A command that ended long ago is only the last one: it does not explain what the heap does now.
- `vaultEvents` counts the vault's `create`, `modify`, `delete` and `rename` events and the metadata cache's `changed` events (`metadataChanged`) since the previous line, whoever caused them: a command, a sync plugin, or a script driving Obsidian from outside. A mass trash shows as `"delete": 2500`, a mass rename as a large `rename` with as many `metadataChanged` as the links it updated. At startup, `create` counts every file the vault loads.

The history window (click the status bar readout) shows the same two fields, the vault events as `delete 250, rename 40`, with the events that did not happen left out.

## When a snapshot is skipped

A heap snapshot can crash the Obsidian it describes, and leave an empty file. So before each one, the critical one and `Take heap snapshot now` alike, the plugin collects the garbage, measures the heap that is left, and skips the snapshot unless all of these hold:

1. **The heap holds at most 1 GB.** The snapshot starts with one table of every object in the heap, and past about 53.7 million objects that table no longer fits in memory: Chromium ends the window at once. A heap of small objects reaches that number at 1 GB, whatever the heap limit is.
2. **The machine has 20 times the heap free, plus 2 GB.** The snapshot is built outside the JavaScript heap. A heap of 650 MB took almost 10 GB. On macOS this is not checked, because the system does not say how much memory is really available.
3. **The disk has room for 6 times the heap, plus 512 MB.**

A notice and the trail then say which one failed, and an allocation profile is written instead while the sampler runs. To get a snapshot all the same, take it earlier, before the heap has grown, or turn off the plugins you do not suspect. Closing other apps helps with the second one.

## Reading a heap snapshot

1. Open DevTools (`Ctrl/Cmd + Shift + I`), and go to the **Memory** tab.
2. Click **Load**, and pick the `.heapsnapshot` file.
3. In the **Summary** view, sort by **Retained Size**. The constructors at the top hold the memory. Expand one, and select an object to see its **Retainers**: the chain of references that keeps it alive, which usually ends in the plugin or the cache that leaks.
4. To see what grew, take two snapshots some minutes apart, load both, and pick **Comparison** in the second one.

A snapshot of a heap near its limit takes long to load, and DevTools needs memory of its own to do it. Load it in a fresh window, or in the DevTools of a Chromium browser, rather than in the Obsidian that is about to crash.

## Reading an allocation profile

The trail line already names the plugins, such as `allocations <file>: plugin:busy-plugin 812 MB (64%), Obsidian 240 MB (19%), ...`. An allocation is charged to the innermost plugin on its stack, so a plugin that allocates through Obsidian's API is charged for it. Allocations with no plugin on the stack are charged to `Obsidian`, or to the script they came from. Callbacks that run later, such as timers and promises, start a new stack, so their allocations are charged to the plugin whose code they run, not to the one that scheduled them.

The share counts what a plugin allocated, garbage included, not what it still holds. That is the kind of growth that crashes a renderer under churn. A plugin that holds a little and never lets go shows up only in a heap snapshot. The window is the time since the previous profile, or since the sampler started, and the notice says how long it was: a short burst counts for less in a long, quiet window.

To see the functions, open DevTools, go to the **Memory** tab, click **Load** and pick the `.heapprofile` file, then sort the **Bottom-Up** view by **Self Size**.

## Raising the limit for a diagnosis run

A crash at the limit leaves no time to look around. To get that time, start Obsidian with a bigger limit, so the heap can grow past the point where it used to crash while the monitor records it:

```text
Obsidian.exe --js-flags=--max-old-space-size=8192
```

The value is in megabytes. Electron passes Chromium's `--js-flags` switch on to V8 in the renderer, and the status bar readout shows the limit that is actually in effect, so you can check that the flag was taken. Add `--expose-gc` to the same switch, as in `--js-flags="--max-old-space-size=8192 --expose-gc"`, to enable the `Force garbage collection` command: if the heap stays high right after it, the memory is really held, not merely waiting to be collected.

The settings keys are listed in [06 Settings](<./06 Settings.md>).
