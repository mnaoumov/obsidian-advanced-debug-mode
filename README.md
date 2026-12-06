# Advanced Debug Mode

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/mnaoumov) [![GitHub release](https://img.shields.io/github/v/release/mnaoumov/obsidian-advanced-debug-mode)](https://github.com/mnaoumov/obsidian-advanced-debug-mode/releases) [![Obsidian downloads](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%27advanced-debug-mode%27%5D.downloads&label=Obsidian%20downloads)](https://community.obsidian.md/plugins/advanced-debug-mode) [![Minimum Obsidian version](https://img.shields.io/github/manifest-json/minAppVersion/mnaoumov/obsidian-advanced-debug-mode?label=Obsidian)](https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/main/manifest.json) [![Coverage: 100%](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/mnaoumov/obsidian-advanced-debug-mode)

An error thrown inside a callback or an `await` arrives in the console with most of its stack already gone: you get the frame that threw and almost nothing about who called it. Debugging a plugin in [Obsidian](https://obsidian.md/) then means guessing, or littering the code with logging until the path becomes obvious.

This plugin restores those frames. It keeps long stack traces across callback and `async` boundaries, turns off the timeouts that fire while you sit on a breakpoint, brings DevTools to the mobile app, and gives the `debug` namespaces a UI instead of hand-edited `localStorage`.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-desktop-1.png"><img src="images/screenshots/screenshot-desktop-1.png" alt="Without it: the throw, and no idea who called" width="600"></a>

<details>
<summary>More screenshots</summary>

<div>
<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-desktop-2.png"><img src="images/screenshots/screenshot-desktop-2.png" alt="With it: the whole chain, hop by hop" width="600"></a>
<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-desktop-3.png"><img src="images/screenshots/screenshot-desktop-3.png" alt="Across await too, when you opt in" width="600"></a>
<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-desktop-4.png"><img src="images/screenshots/screenshot-desktop-4.png" alt="Real dev tools, inside the app itself" width="600"></a>
<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-desktop-5.png"><img src="images/screenshots/screenshot-desktop-5.png" alt="Turn it on from the command palette" width="600"></a>
<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-mobile-1.png"><img src="images/screenshots/screenshot-mobile-1.png" alt="A console on a phone, and the error in it" width="270"></a>
<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-mobile-2.png"><img src="images/screenshots/screenshot-mobile-2.png" alt="Ask the running app a question, right here" width="270"></a>
<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-mobile-3.png"><img src="images/screenshots/screenshot-mobile-3.png" alt="Elements, network and resources — on a phone" width="270"></a>
<a href="https://github.com/mnaoumov/obsidian-advanced-debug-mode/blob/HEAD/images/screenshots/screenshot-mobile-4.png"><img src="images/screenshots/screenshot-mobile-4.png" alt="Turn it on from the command palette" width="270"></a>
</div>

</details>

<!-- markdownlint-enable MD033 -->

## Demo vault

**The documentation is a demo vault.** Every feature has a note that explains what it does and why you would want it, with buttons that throw real errors so you can watch the traces yourself.

**[Start reading here](<./demo-vault/00 Start.md>)** — it is plain markdown, so it works on `GitHub` with nothing installed.

A copy of the vault ships with every release. You can access it via any of the following:

1. Running the `Advanced Debug Mode: Open demo vault` command, on desktop. The command is not available on mobile, so use the next option there.
2. Downloading `advanced-debug-mode-demo-vault.zip` from the [Releases](https://github.com/mnaoumov/obsidian-advanced-debug-mode/releases). It unzips into a single `advanced-debug-mode-demo-vault-<version>` folder.
3. Browsing its source in [`demo-vault/`](./demo-vault/README.md) in this repository.

## What it does

- **Obsidian's own debug mode**, toggled from a command instead of the console. [01 Debug mode](<./demo-vault/01 Debug mode.md>)
- **Long stack traces** — the frames behind a callback boundary, kept rather than discarded. [02 Long stack traces](<./demo-vault/02 Long stack traces.md>)
- **Async long stack traces** — the same across `await`, opt-in because it is desktop-only. [03 Async long stack traces](<./demo-vault/03 Async long stack traces.md>)
- **Timeouts that do not fire while you are on a breakpoint**, so a slow debugging session does not trip Obsidian's own long-running-task limits. [04 Long running tasks](<./demo-vault/04 Long running tasks.md>)
- **Every debug switch in one place** — the app-wide switches that libraries and plugins built on `@mnaoumov/typescript-lib` register, such as keeping a timed out `runWithTimeout` operation running, listed as toggles and saved across reloads, with a notice naming any switch left away from its default. [04 Long running tasks](<./demo-vault/04 Long running tasks.md>)
- **DevTools on mobile**, where the app has none, plus a UI for the `debug` library's namespaces. [05 More debug tools](<./demo-vault/05 More debug tools.md>)
- **Obsidian's DevTools open at startup, on the panel you want** — opened as soon as the plugin loads and in each pop-out window, optionally closed again on unload, plus an `Open DevTools on <panel>` command for Elements, Console, Sources, Network, Performance, Memory and Application. Desktop only. [05 More debug tools](<./demo-vault/05 More debug tools.md>)
- **Loaded before every other plugin** — an opt-in setting that keeps this plugin first in the load order, so DevTools opened on load, the long stack traces and the debug namespaces see every other plugin start. [05 More debug tools](<./demo-vault/05 More debug tools.md>)
- **Any plugin's debug messages in one step** — a view listing every installed plugin with a checkbox, a filter and all on / all off, so you can change several at once; a command that flips the one you pick; and a toggle per plugin in settings — instead of the `window.DEBUG.enable('<plugin-id>')` line a README asks you to type. [05 More debug tools](<./demo-vault/05 More debug tools.md>)
- **Console messages that keep their real source** — DevTools links each message to the code that logged it, not to this plugin's wrappers. [05 More debug tools](<./demo-vault/05 More debug tools.md>)
- **Every notice in the console** — Obsidian's and every plugin's notices logged through the `advanced-debug-mode:notices` debug namespace with their source (Obsidian or the plugin that showed them), text and time, so one that vanished can still be read beside the messages around it. [05 More debug tools](<./demo-vault/05 More debug tools.md>)
- **A panic button for a runaway operation** — the app-wide shared abort, as a hotkey-bindable command and a settings button instead of a line typed into the console. [05 More debug tools](<./demo-vault/05 More debug tools.md>)
- **Every setting**, by the key it is stored under. [06 Settings](<./demo-vault/06 Settings.md>)
- **Slow plugin loading on purpose** — delays before or after each other plugin's `onload`, the metadata cache's first resolve and the layout load, so you can test how a plugin behaves when its neighbors load slowly. [07 Plugin load delays](<./demo-vault/07 Plugin load delays.md>)
- **Which plugin slows the startup** — each plugin's load time, measured without the load delays, a notice naming the slowest at startup, a command that shows them all, and on desktop a history of every startup in a JSON-lines file, so startups can be compared over time. [09 Plugin load times](<./demo-vault/09 Plugin load times.md>)
- **Evidence for an out-of-memory crash**, when the window goes blank — a status bar readout of the heap against its limit, a trail of samples on disk that survives the crash, warnings near the limit, and a heap snapshot written automatically or on command, plus how to raise the limit for a diagnosis run and read the snapshot. Desktop only. [08 Memory troubleshooting](<./demo-vault/08 Memory troubleshooting.md>)

## See also

[My other Obsidian resources](https://mnaoumov.dev/obsidian/)

| Plugin | Features | How `Advanced Debug Mode` differs |
| --- | --- | --- |
| [`Auto DevTools`](https://github.com/churnish/auto-devtools) | Opens DevTools at launch and in pop-out windows; commands for each DevTools panel; desktop only | Different scope; does not open DevTools by itself; adds mobile DevTools through `eruda`, long stacks, debug namespaces, switches and task timeouts |
| [`Logcollector`](https://community.obsidian.md/plugins/logcollector) | `Logstravaganza` fork; external log files; UTC/local timestamps; plain text | Complementary console tooling; changes console output; no log file |
| [`Logstravaganza`](https://community.obsidian.md/plugins/logstravaganza) | Console calls and uncaught exceptions saved to a vault note | Complementary console tooling; changes console output; no log file |
| [`Notice logger`](https://community.obsidian.md/plugins/notice-logger) | Every notice logged to the console; optional prefix and timestamp | Complementary console tooling; does not log notices |
| [`Startup Metrics Logger`](https://community.obsidian.md/plugins/startup-metrics-logger) | Per-plugin startup load times; time to layout ready; JSON, Markdown and JSON-lines history | Covers plugin loading from another side: delays plugin loads to expose ordering bugs; does not measure load times |
| [`vConsole`](https://community.obsidian.md/plugins/vconsole) | In-page console; network, DOM and storage tools; JavaScript prompt | Alternative mobile DevTools through `eruda`; long stacks, debug namespaces, switches and task timeouts |

Last searched for similar plugins on 2026-11-27.

## Installation

The plugin is available in [the official Community Plugins repository](https://community.obsidian.md/plugins/advanced-debug-mode).

### Beta versions

To install the latest beta release of this plugin (regardless if it is available in [the official Community Plugins repository](https://community.obsidian.md) or not), follow these steps:

1. Ensure you have the [BRAT plugin](https://community.obsidian.md/plugins/obsidian42-brat) installed and enabled.
2. Click [Install via BRAT](https://intradeus.github.io/http-protocol-redirector?r=obsidian://brat?plugin=https://github.com/mnaoumov/obsidian-advanced-debug-mode).
3. An Obsidian pop-up window should appear. In the window, click the `Add plugin` button once and wait a few seconds for the plugin to install.

## Debugging

**Turning debug messages on and off is what this plugin does.** Run `Advanced Debug Mode: Open plugin debug messages` (or click the bug icon in the ribbon) and tick `Advanced Debug Mode` — or any other installed plugins, as many as you like. For a single plugin, `Advanced Debug Mode: Toggle debug messages for a plugin...` flips the one you pick, and the **Plugin debug messages** group of `Settings -> Community plugins -> Advanced Debug Mode` has a toggle per plugin. None of them touches the console or `localStorage`. See [05 More debug tools](<./demo-vault/05 More debug tools.md>).

The console form still works, and is the one to use if this plugin is not loaded yet, which is exactly when you would need it:

```js
window.DEBUG.enable('advanced-debug-mode');
```

For more details, refer to the [documentation](https://mnaoumov.dev/obsidian-lib/guides/debugging/).

## Changelog

All notable changes to this project will be documented in the [CHANGELOG](./CHANGELOG.md).

## Contributing

Contributions are welcome — see [CONTRIBUTING](./CONTRIBUTING.md) to get set up.

## Support

<!-- markdownlint-disable MD033 -->

<a href="https://www.buymeacoffee.com/mnaoumov" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="60" width="217"></a>

<!-- markdownlint-enable MD033 -->

### Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-advanced-debug-mode/issues/new/choose), not as blank issues.

To report a bug from inside Obsidian, run the `Advanced Debug Mode: Report a bug` command. It opens the bug form with the plugin version, the Obsidian version and your operating system already filled in.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-advanced-debug-mode/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the plugin version, the Obsidian version and your operating system.

## License

© [Michael Naumov](https://github.com/mnaoumov/)
