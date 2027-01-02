# Logs

What the monitors find is gone when Obsidian closes or crashes, unless it is on disk. On desktop, `Advanced Debug Mode` keeps it in one folder per vault, and deletes what is old. On mobile nothing is written.

## The logs folder

Run **`Open logs folder`**, or press the button of the same name in the **Logs** settings group, which also shows the path: `obsidian-advanced-debug-mode/<vault name>-<vault id>` under the system temp folder. It is not in the vault, so the logs stay out of whatever syncs the vault. Your system may clean its temp folder, and the plugin makes the folder again when it needs it.

| Subfolder | What is in it |
| --- | --- |
| `reports` | `freeze-report-<time>.md`: what a freeze notice said, readable as it is. Start here. |
| `freezes` | `freeze-trail.jsonl` with every freeze, the `freeze-profile-<time>.cpuprofile` files, and the `stall-<time>.json` captures ([10 Freeze monitor](<./10 Freeze monitor.md>)). |
| `memory` | `memory-trail.jsonl` with every sample and stall, the heap snapshots and the allocation profiles ([08 Memory troubleshooting](<./08 Memory troubleshooting.md>)). |
| `startup` | `startup-history.jsonl` ([09 Plugin load times](<./09 Plugin load times.md>)) and the startup CPU profiles. |
| `cpu-profiles` | The profiles you recorded with **`Record CPU profile`** ([11 CPU profile](<./11 CPU profile.md>)). |

`health.json`, beside those folders, is for a script outside Obsidian ([10 Freeze monitor](<./10 Freeze monitor.md#health-file>)).

## How much is kept

At startup and every hour, the plugin deletes the logs older than **Keep logs for days** (14 by default). Then, if the logs still take more than **Logs size limit** (100 MB by default), it deletes the oldest until they fit. A trail that grows past **Trail size limit** (10 MB by default) is renamed to a single backup, such as `freeze-trail.jsonl.1`, and started again.

Only files the plugin wrote by itself are deleted, recognized by their names. What you asked for by a command, a CPU profile, a heap snapshot or an allocation profile, stays until you delete it. A heap snapshot the plugin took by itself is deleted by age only, because one can be larger than all the other logs together.

## Turning the logs off

With **Keep logs** off, the plugin writes no log by itself: no trail, no freeze profile, no report, no stall capture, no startup history and no automatic heap snapshot. It then offers to delete the logs it already kept. The notices, their details, **Copy report** and the histories in Obsidian still work until it closes, and what you ask for by a command is still written.

```codescript-toolkit-button
---
caption: Turn the logs off
---
await require('/demoSetup.ts').changeSettings(app, { shouldKeepLogs: false });
```

```codescript-toolkit-button
---
caption: Turn the logs back on
---
await require('/demoSetup.ts').changeSettings(app, { shouldKeepLogs: true });
```

Manual equivalent: open **Settings -> Community plugins -> `Advanced Debug Mode`**, and switch **Keep logs**. The question about the logs already kept is asked only there.
