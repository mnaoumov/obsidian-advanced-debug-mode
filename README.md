# Advanced Debug Mode

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/mnaoumov) [![GitHub release](https://img.shields.io/github/v/release/mnaoumov/obsidian-advanced-debug-mode)](https://github.com/mnaoumov/obsidian-advanced-debug-mode/releases) [![Obsidian downloads](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%27advanced-debug-mode%27%5D.downloads&label=Obsidian%20downloads)](https://community.obsidian.md/plugins/advanced-debug-mode) [![Minimum Obsidian version](https://img.shields.io/github/manifest-json/minAppVersion/mnaoumov/obsidian-advanced-debug-mode?label=Obsidian)](https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/main/manifest.json) [![Coverage: 100%](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/mnaoumov/obsidian-advanced-debug-mode)

Keeps the whole stack trace of an error thrown across callbacks and `await`, and adds the debugging tools the app lacks, on desktop and mobile.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-desktop-2.png"><img src="images/screenshots/screenshot-desktop-2.png" alt="With it: the whole chain, hop by hop" width="600"></a>

<!-- markdownlint-enable MD033 -->

- Long stack traces that keep the frames behind every callback boundary, and across `await` when you opt in.
- DevTools on the mobile app, and Obsidian's own DevTools opened at startup on the panel you want.
- Any plugin's debug messages switched on or off from a view, a command or a toggle, never from the console.
- Timeouts that do not fire while you sit on a breakpoint, and every app-wide debug switch in one place.
- Startup, freeze, CPU and memory evidence: each plugin's load time, deliberate load delays, a record of every freeze, the call stack of a freeze that never ends, a CPU profile summed per plugin, and a heap trail that outlives a crash.

## Quick start

1. Install the plugin from [the official Community Plugins repository](https://community.obsidian.md/plugins/advanced-debug-mode) and enable it.
2. Open DevTools (`Ctrl/Cmd + Shift + I`) and throw an error from a `setTimeout` callback: long stack traces are on by default, so the console shows the whole chain.
3. Open the plugin's settings to switch on async long stack traces, mobile DevTools and the other tools you want.

The documentation is an interactive demo vault, with buttons that throw real errors so you can watch the traces yourself. You can open it by:

1. [Browsing it online](https://mnaoumov.dev/obsidian-advanced-debug-mode/), with nothing installed.
2. Running the `Advanced Debug Mode: Open demo vault` command, on desktop.
3. Downloading `advanced-debug-mode-demo-vault.zip` from the [Releases](https://github.com/mnaoumov/obsidian-advanced-debug-mode/releases).

## Feature tour

### Long stack traces

An error thrown inside a callback reaches the console with only the frame that threw, and nothing about who scheduled it. This plugin keeps the frames behind timers, event handlers and promise callbacks, and with async long stack traces on, behind every `await` too.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-desktop-3.png"><img src="images/screenshots/screenshot-desktop-3.png" alt="Across await too, when you opt in" width="600"></a>

<!-- markdownlint-enable MD033 -->

More: [Long stack traces](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/long-stack-traces/), [Async long stack traces](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/async-long-stack-traces/)

### DevTools everywhere

The mobile app has no console, so this plugin brings one, with elements, network and a prompt to ask the running app a question. On desktop it opens Obsidian's own DevTools as soon as it loads, in every window, on the panel you pick.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-mobile-1.png"><img src="images/screenshots/screenshot-mobile-1.png" alt="A console on a phone, and the error in it" width="270"></a>

<!-- markdownlint-enable MD033 -->

More: [More debug tools](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/more-debug-tools/)

### Debug messages and notices

A view lists every installed plugin with a checkbox, so turning on a plugin's debug messages no longer means typing `window.DEBUG.enable('<plugin-id>')` into the console. Every notice is logged too, with its source, its text and the time, so a notice that vanished can still be read.

More: [More debug tools](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/more-debug-tools/)

### Breakpoints without timeouts

Obsidian aborts an internal task that takes too long, and a pause on a breakpoint makes every task take too long. This plugin lets those tasks run while you debug, and lists every app-wide debug switch the libraries register as a toggle.

More: [Long running tasks](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/long-running-tasks/)

### Startup, freezes, CPU and memory

Each plugin's load time is measured at every startup, split into evaluating its `main.js` and running its `onload`, and its minimum, median and maximum over the recorded startups tell a slow plugin from a slow startup. Other plugins can be made to load slowly on purpose to expose ordering bugs, and every freeze past a threshold is counted in the status bar and kept in a history with its duration, what Chromium attributes it to and the last command. On desktop, a rolling CPU profile names the plugin, Obsidian or garbage collection behind each freeze with its heaviest call stack and a notice, a watchdog in the main process captures the call stack of a freeze that never ends every 30 seconds while it lasts, `Record CPU profile` sums the CPU time per plugin into a `.cpuprofile` that DevTools opens, `Profile the next startup` does the same from this plugin's load to layout ready and links the profile from the startup history, and a status bar readout, a trail on disk and an automatic heap snapshot leave evidence for an out-of-memory crash, while the allocation sampler names a plugin that allocated most of the memory in a notice with a Disable button, never disabling it by itself; `Copy performance report` puts the versions, the plugin list, the last startup, the worst freezes and the heap into one text block for a bug report, with no note or file names; and `Start startup bisect` narrows a slow startup to one plugin over a few automatic restarts, disabling half of the remaining suspects each time, and enables the original plugins again when it finishes or is cancelled.

More: [Plugin load times](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/plugin-load-times/), [Freeze monitor](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/freeze-monitor/), [Plugin load delays](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/plugin-load-delays/), [Memory troubleshooting](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/memory-troubleshooting/), [CPU profile](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/cpu-profile/), [Performance report](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/performance-report/), [Startup bisect](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/startup-bisect/)

## Documentation

- [Documentation](https://mnaoumov.dev/obsidian-advanced-debug-mode/): the demo vault as a website, one guide per feature.
- [Settings](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/settings/): every setting, by the key it is stored under.
- [Health file](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/freeze-monitor/#health-file): `obsidian-advanced-debug-mode/<vault name>-<vault id>/health.json` under the system temp folder, which tells a script outside Obsidian whether the window is stuck, and every field in it.
- [Debug mode](https://mnaoumov.dev/obsidian-advanced-debug-mode/guides/debug-mode/): Obsidian's own debug mode, toggled from a command.
- [Debugging](https://mnaoumov.dev/obsidian-lib/guides/debugging/): debug messages for this plugin (id: `advanced-debug-mode`) are hidden by default. Turning them on is what this plugin does, and before it loads, `window.DEBUG.enable('advanced-debug-mode')` in the console does the same.
- [Changelog](https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/CHANGELOG.md)
- [Contributing](https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/CONTRIBUTING.md)
- [Beta versions](https://github.com/mnaoumov/obsidian-advanced-debug-mode/releases): install the latest beta with [BRAT](https://community.obsidian.md/plugins/obsidian42-brat), by clicking [Install via BRAT](https://intradeus.github.io/http-protocol-redirector?r=obsidian://brat?plugin=https://github.com/mnaoumov/obsidian-advanced-debug-mode).

## See also

[My other Obsidian resources](https://mnaoumov.dev/obsidian/)

| Plugin | Features | How `Advanced Debug Mode` differs |
| --- | --- | --- |
| [`Auto DevTools`](https://github.com/churnish/auto-devtools) | Opens DevTools at launch and in pop-out windows; commands for each DevTools panel; desktop only | Different scope; does not open DevTools by itself; adds mobile DevTools through `eruda`, long stacks, debug namespaces, switches and task timeouts |
| [`Logcollector`](https://community.obsidian.md/plugins/logcollector) | `Logstravaganza` fork; external log files; UTC/local timestamps; plain text | Complementary console tooling; changes console output; no log file |
| [`Logstravaganza`](https://community.obsidian.md/plugins/logstravaganza) | Console calls and uncaught exceptions saved to a vault note | Complementary console tooling; changes console output; no log file |
| [`Notice logger`](https://community.obsidian.md/plugins/notice-logger) | Every notice logged to the console; optional prefix and timestamp | Complementary console tooling; does not log notices |
| [`Startup Metrics Logger`](https://community.obsidian.md/plugins/startup-metrics-logger) | Per-plugin startup load times; time to layout ready; JSON, Markdown and JSON-lines history | Ported into this plugin, which adds the evaluation and `onload` split, min, median and max over the startups, and load delays that expose ordering bugs |
| [`vConsole`](https://community.obsidian.md/plugins/vconsole) | In-page console; network, DOM and storage tools; JavaScript prompt | Alternative mobile DevTools through `eruda`; long stacks, debug namespaces, switches and task timeouts |

Last searched for similar plugins on 2026-11-27.

## Support

<!-- markdownlint-disable MD033 -->

<a href="https://www.buymeacoffee.com/mnaoumov" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="60" width="217"></a>

<!-- markdownlint-enable MD033 -->

### Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-advanced-debug-mode/issues/new/choose), not as blank issues.

To report a bug from inside Obsidian, run the `Advanced Debug Mode: Report a bug` command. It opens the bug form with the plugin version, the Obsidian version and your operating system already filled in. `Advanced Debug Mode: Request a feature` opens the feature request form with the plugin version filled in, and `Advanced Debug Mode: Start a discussion` opens a new question in the repository's Discussions.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-advanced-debug-mode/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the plugin version, the Obsidian version and your operating system.

## License

© [Michael Naumov](https://github.com/mnaoumov/)
