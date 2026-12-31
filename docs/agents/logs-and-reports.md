# The logs folder, the trails, the tracked activity and the performance report

## The files under `src/`

- `diagnostics/command-activity.ts` — `CommandActivityTracker`: hands `executeCommand` a stand-in command (`Object.create(command)`) whose callbacks report when they start and when the promise they return settles, so the memory trail and the freeze monitor say `command <id> running 42s` or `command <id> ended 300s ago (ran 80s)`. See below
- `diagnostics/logs.ts` — pure: the logs folder (`getLogsFolder`, `<system temp>/obsidian-advanced-debug-mode/<vault name>-<app.appId>`), its `LogSubfolder`s, `getLogRetention` (which file names the plugin wrote by itself, and how the limits treat each), `selectLogsToDelete` and `appendToTrail` (rotation to one `.1` backup)
- `diagnostics/logs-component.ts` — `LogsComponent`: the one place that `require()`s `node:fs`, `node:os` and `node:path` for the trails, reports and profiles; `append`, `write`, `readTrail`, `openFolder`, `openFile`, the cleanup at layout ready and every hour, and `offerToDeleteLogs`. Every path is `null` and every write a no-op off the desktop app. See below
- `diagnostics/open-logs-folder-command.ts` — the desktop-only `Open logs folder` command; the `Logs` settings group has the same button
- `performance-report/performance-report.ts` — pure builders of the `Copy performance report` text: the environment (`obsidian-lib`'s bug-report list), the last startup (10 slowest plugins, 10 by median over the history), the freeze monitor's 5 longest freezes and the freeze profiler's culprits and 5 worst segments, and the heap (the memory monitor's latest sample, else `performance.memory`). No vault content and no path: a command id that is not plain `<prefix>:<name>` keeps only its prefix, a script URL becomes `another script`, stacks and profile paths are left out. Obsidian's own startup span tree is module-private in `app.js` (Settings > General, the timer button beside "Notify if startup takes longer than expected", opens the `Startup time` modal), so the report says where to copy it
- `performance-report/copy-performance-report-command.ts` — the cross-platform `Copy performance report` `GlobalCommandHandler`: gathers the state, writes it through `activeWindow.navigator.clipboard`, and on a refusal logs the report to the console

## The last command is tracked by wrapping its callback, and vault events are counted per sample

- **Obsidian's `executeCommand` drops what the command's callback returns**, so up to 1.18.0 the trail named the last command started with `<n>s ago` and kept that label until the next command. A diagnosis read 58 minutes of `check-consistency ... ago` as an hour-long run; the command had finished in about 80 s. `CommandActivityTracker.wrapCommand` gives `executeCommand` (through `originalMethodBound`) an `Object.create(command)` stand-in whose `callback` / `checkCallback(false)` / `editorCallback` / `editorCheckCallback(false)` record the start and, on a returned promise, its settle. A `checking: true` call is never tracked. The command object Obsidian holds is not touched.
- **Only what the callback awaits is "running".** Work a command starts and leaves (a timer, a promise it does not await) ends the run early, which the demo-vault note says.
- **Heavy vault work often never passes through the command palette**: other sessions drove the vault through `obsidian eval` (mass trashes, renames, link updates) while the renderer died, and the trail said nothing. So each sample carries `vaultEvents`, the counts since the previous trail line (every `readSample` takes and resets them, so snapshot and allocation lines start a new interval too).
- The freeze monitor uses the same tracker for its `activity`.

## The memory trail is written synchronously, and the logs go to the temp folder

- **The point of the trail is to outlive a renderer OOM**, which takes the console and every in-memory buffer with it. So each sample is an `appendFileSync`, never a buffered or async write: a renderer that dies right after a sample still leaves it on disk. One JSON object per line, so a file cut short still parses up to its last whole line.
- **The logs folder is under `os.tmpdir()`, not the vault or the plugin folder.** A snapshot is about the size of the used heap, gigabytes near the limit, and the vault, `.obsidian` included, is often synced or under version control.
- **The snapshot is written once per session at critical, behind `getSnapshotRefusal`** (see [memory.md](memory.md)), because `writeHeapSnapshot` blocks the renderer and can end it. The notice before it is given 100 ms to paint.
- **The desktop integration test is the only check that the real `v8` calls work** through the facade's guarded `require()`: it turns the monitor on with a 1 s interval, reads the status bar and the trail, and takes a real snapshot. Values crossing the eval bridge turn `undefined` into `null`, which the test accounts for.

## The logs folder is fixed, and only files the plugin wrote by itself are ever deleted

- **There is no folder setting.** One fixed path per vault, shown in the settings with a button, was chosen over a setting nobody could find the files by. `app.appId` keeps two vaults of one name apart.
- **`shouldKeepLogs` governs what the plugin writes by itself; a command always writes.** So the check belongs to the caller, not to `LogsComponent`, and a new automatic log must make it. With it off, `health.json` is still kept (it is a contract with a reader outside the app, not a log), the stall watchdog captures nothing, no snapshot is taken at critical, and an automatic allocation profile is only computed, for the culprit notice.
- **A new automatic log needs a rule in `AUTOMATIC_LOG_RULES`**, or it is never cleaned up and `Keep logs` never offers to delete it. A file no rule matches is never touched, so what the user asked for (`cpu-profile-*`, `startup-cpu-profile-*`, `*-manual.*`) must keep matching none.
- **A heap snapshot is limited by age only and does not count toward the size limit.** One can be gigabytes: counted, it would delete every other log at the next cleanup.
- **The trails count toward the size limit but are never picked for it**, because their own rotation bounds them; with their backups they take about 20 MB each at the default.
- **The folder is made before every write**, because the system may clean its temp folder while the app runs.
- **An integration test finds the folder with `prepareLogsFolder()`** (`src/test-helpers/`), which also empties it: the path cannot be redirected to a folder per test any more.
