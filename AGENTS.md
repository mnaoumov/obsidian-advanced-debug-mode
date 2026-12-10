# AGENTS.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-advanced-debug-mode/issues/new/choose), not as blank issues.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-advanced-debug-mode/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the plugin version, the Obsidian version and your operating system.

## Overview

`Advanced Debug Mode` is an Obsidian plugin that enhances the debugging experience: it toggles Obsidian's built-in debug mode (keeping inline source maps), preserves long (and async) stack traces, manages `debug`-library namespaces from the UI, surfaces DevTools (via `eruda`) on mobile, and lets you temporarily disable Obsidian's long-running-task timeouts. It is built on `@mnaoumov/obsidian-lib` and `@mnaoumov/typescript-lib`.

## Commands

| Task                        | Command                                 |
|-----------------------------|-----------------------------------------|
| TypeScript check            | `npm run build:compile`                 |
| Build                       | `npm run build`                         |
| Dev (watch)                 | `npm run dev`                           |
| Lint                        | `npm run lint`                          |
| Lint (fix)                  | `npm run lint:fix`                      |
| Format                      | `npm run format`                        |
| Format (check)              | `npm run format:check`                  |
| Spellcheck                  | `npm run spellcheck`                    |
| Markdown lint               | `npm run lint:md`                       |
| Markdown lint fix           | `npm run lint:md:fix`                   |
| Unit tests                  | `npm test`                              |
| Coverage                    | `npm run test:coverage`                 |
| Integration tests           | `npm run test:integration`              |
| Store screenshots           | `npm run capture:screenshots`           |
| Store screenshots (desktop) | `npm run capture:screenshots:desktop`   |
| Store screenshots (Android) | `npm run capture:screenshots:android`   |
| Branch gate                 | `npm run gate`                          |
| Commit (wizard)             | `npm run commit`                        |
| Release (on CI)             | `gh workflow run release.yml`           |
| Release (local)             | `npm run release`                       |

## Architecture

- **Root config files** are thin re-exports — actual logic lives in `scripts/` (`eslint.config.mts` → `scripts/eslint-config.ts`, etc.).
- **`src/`** — plugin source, grouped by subject (`settings/`, `debug-controls/`, `plugin-debug-messages/`, `dev-tools/`, `operations/`, `long-stack-traces/`); `demo-vault/` holds the demo-vault and screenshot suites. Tests stay beside their source files:
  - `main.ts` — Obsidian entry point (imports the stylesheet, default-exports `Plugin`)
  - `plugin.ts` — `Plugin extends PluginBase`; `onloadImpl` wires up all child components (settings, settings tab, DevTools, command handler, long-running tasks, error stack-trace limit, long stack traces)
  - `settings/plugin-settings.ts` — `PluginSettings` data class with the plugin's setting defaults
  - `settings/plugin-settings-component.ts` — `PluginSettingsComponentBase` subclass that loads/saves settings
  - `settings/plugin-settings-tab.ts` — settings UI tab (declarative `getSettingDefinitionItems()`) for debug mode, mobile emulation, debug namespaces, long/async stack traces, stack-trace limit, task timeouts, the shared-abort button, a "Load order" group (the `Load first` switch, `shouldLoadFirst`), a "Freeze monitor" group (the switch, the threshold and the trail switch), a "Plugin load delays" group (the switch, delay mode and position, default, per-plugin text area, jitter, and the two startup delays, all disabled while the switch is off), a "Plugin load times" group (the measurement switch), a "Plugin debug messages" group with an "Open as a view" button and one toggle per installed plugin (kept in step with the namespaces text area both ways), and a "Debug switches" group with one toggle per switch in `@mnaoumov/typescript-lib`'s registry (`getDebugSwitches()`)
  - `debug-controls/debug-switches-component.ts` — `DebugSwitchesComponent`: persists the debug switches in `debugSwitches` (only values away from their default), applies them on load, names them in a notice, and puts them back to their defaults on unload
  - `plugin-debug-messages/plugin-debug-messages.ts` — `PluginDebugMessages`: lists the installed plugins and turns one plugin's `<id>` + `<id>:*` debug namespaces on or off, adding `-<id>` / `-<id>:*` only when a wildcard would otherwise keep it on; `isNamespaceEnabled` applies the `debug` library's rule (a matching `-` entry wins)
  - `plugin-debug-messages/plugin-debug-messages-view.ts` — `PluginDebugMessagesView` (`ItemView`, opened in the right sidebar by `openPluginDebugMessagesView`): a filter, "Only enabled plugins" / "Only checked", "All on" / "All off" on the filtered rows, a "Library messages" row (`*:obsidian-lib:*`), and a checkbox per installed plugin. No event announces a namespace change or a plugin install/enable, so while open it compares `PluginDebugMessages.getStateSnapshot()` every 500 ms and re-renders only on a change
  - `plugin-load-delays/plugin-load-delays-component.ts` — `PluginLoadDelaysComponent` (`MonkeyAroundComponent`): patches `app.plugins.loadPlugin` to wait before or after another plugin's load, and at startup `metadataCache.initialize` and `workspace.loadLayout`; keeps this plugin first in `enabledPlugins` while `Load first`, the delays or the measurement is on (turning `Load first` off leaves the order as it is), names the plugins that loaded before it at startup, and reports only the delays it applied. See below
  - `plugin-load-delays/plugin-load-delays.ts` — pure helpers: the per-plugin delay with jitter, the async / busy-wait `delay`, and the `<plugin-id>: <ms>` text area parser and formatter
  - `plugin-load-times/plugin-load-times.ts` — `PluginLoadTimes` (the measured loads, startup and later, and the startup delays applied, shared by the two components), `buildStartupReport` (slowest first, each load split into evaluation and onload, with the `main.js` size), the JSON-lines history line, and `getPluginLoadTimeStatistics` (min, median and max per plugin over the history, lines that do not parse skipped). Ported from `Startup Metrics Logger` (MIT); its license is kept in the file header
  - `plugin-load-times/plugin-load-times-component.ts` — `PluginLoadTimesComponent`: at layout ready of a measured startup, builds the report, shows a notice with the slowest plugins, reads each measured plugin's `main.js` size through `vault.adapter.stat`, and on desktop appends the line to `startup-history.jsonl` in the diagnostics folder and reads it back for the statistics (`node:fs`, `node:os` and `node:path` `require()`d behind `Platform.isDesktop`, like the memory facade). See below
  - `plugin-load-times/plugin-load-times-modal.ts` / `show-plugin-load-times-command.ts` — the `Show plugin load times` command and its modal: the startup report, the statistics over the recorded startups (desktop) and the loads since
  - `diagnostics/diagnostics-folder.ts` — `getDiagnosticsFolder`: the `memoryDiagnosticsFolder` setting, or `obsidian-advanced-debug-mode/<vault name>` under the system temp folder; shared by the memory trail, the startup history and the freeze trail
  - `freeze-monitor/freeze-monitor.ts` — pure helpers of the freeze monitor: `FreezeRecord`, the attribution of a `long-animation-frame` entry's script time by source URL (`app://obsidian.md/` and the mobile origins as Obsidian, `plugin:<id>` as that plugin, any other URL as itself, the rest `unattributed`), the status-bar text, the JSON-lines trail line and `FreezeHistory` (a bounded ring)
  - `freeze-monitor/freeze-monitor-component.ts` — `FreezeMonitorComponent` (`MonkeyAroundComponent`): with `shouldMonitorFreezes` on, a `PerformanceObserver` on `long-animation-frame`, `longtask` where that is missing, nothing where neither is reported (iOS); records each entry at or over `freezeThresholdInMilliseconds`, updates the status-bar readout, patches `app.commands.executeCommand` for the last command, and on desktop appends to `freeze-trail.jsonl` (`node:fs` `require()`d behind `Platform.isDesktop`). Reloads itself on a settings change and keeps its history across the reload. See below
  - `freeze-monitor/freeze-history-modal.ts` / `show-freeze-history-command.ts` — the `Show freeze history` command and its modal (the latest 100 freezes, newest first); the status-bar readout opens it too
  - `operations/abort-shared-operation.ts` — `abortSharedOperation`: fires `@mnaoumov/typescript-lib`'s app-wide `ResettableAbortController` with a `SilentError` reason and reports that the abort was signalled
  - `debug-controls/debug-mode.ts` — `DebugMode`: read/toggle Obsidian's debug mode via `app.debugMode`
  - `debug-controls/emulate-mobile-mode.ts` — `EmulateMobileMode`: read/toggle desktop mobile-emulation via `app.emulateMobile`
  - `dev-tools/dev-tools-component.ts` — `DevToolsComponent`: initializes `eruda` DevTools and toggles its entry button. On the mobile app eruda starts at load, so its console holds what was logged before it is opened; on desktop it starts on the first toggle. Unload calls `eruda.destroy()`, which puts the native `console.*` methods back
  - `long-stack-traces/error-stack-trace-limit-component.ts` — saves and restores `Error.stackTraceLimit` across load/unload
  - `operations/long-running-tasks-component.ts` — coordinates the two `FileSystemAdapter` patches and reloads them on settings change
  - `long-stack-traces/multi-weak-map.ts` — `MultiWeakMap`: multi-key map mixing `Map`/`WeakMap` storage per key type
  - `long-stack-traces/types.ts` — shared generic-function types (`GenericFunctionWithOriginalFn`, etc.)
  - `dev-tools/toggle-dev-tools-button-command.ts` — `GlobalCommandHandler` to toggle the DevTools button
  - `dev-tools/native-dev-tools.ts` — Obsidian's own (Chromium) DevTools: `DevToolsPanel`, the frontend panel ids, `getWindowWebContents` (reads `win.electron.remote`, which Obsidian puts on every window it creates, so no `require('electron')`), `openDevTools` (waits for `devtools-opened`, then `devToolsWebContents.executeJavaScript('DevToolsAPI.showPanel(<id>)')`) and `closeDevTools`. See below
  - `dev-tools/native-dev-tools-component.ts` — `NativeDevToolsComponent`: on the desktop app, reaches every window through `obsidian-lib`'s `forEachWindow` (the main window at once, pop-outs already open and opened later once the layout is ready), opens DevTools in each when `shouldOpenDevToolsOnLoad` is on, on the `devToolsPanel` panel, and closes it in every open window on unload when `shouldCloseDevToolsOnUnload` is on (a pop-out that closes while loaded takes its DevTools with it, so the per-window cleanup acts only once `_loaded` is false)
  - `dev-tools/open-dev-tools-on-panel-command.ts` — one `Open DevTools on <panel>` `GlobalCommandHandler` per panel, in the active window, not offered off the desktop app
  - `plugin-debug-messages/toggle-plugin-debug-messages-command.ts` — `GlobalCommandHandler` `Toggle debug messages for a plugin...`: a fuzzy picker of installed plugins, each labelled `On` / `Off`, that flips the chosen one; the one-step form of a README's `window.DEBUG.enable('<plugin-id>')`
  - `plugin-debug-messages/open-plugin-debug-messages-view-command.ts` — `GlobalCommandHandler` `Open plugin debug messages`; the ribbon icon and the settings group's "Open as a view" button open the same view
  - `operations/abort-shared-operation-command.ts` — `GlobalCommandHandler` firing the app-wide shared abort; the hotkey-bindable form of the console's `globalThis[Symbol.for('@mnaoumov/typescript-lib/state')].values.sharedAbortController.value.abort()`
  - `long-stack-traces/long-stack-traces-component.ts` — cross-platform entry; behind `Platform.isDesktop`, lazy-loads the desktop component, `require()`s `node:process` and `node:v8`, injects `process` and `v8.promiseHooks`, and reloads on settings change
  - `long-stack-traces/desktop-long-stack-traces-component.ts` — desktop core: patches `Error` (and child error classes), timers, microtasks, and `Promise` methods to inject long stack-trace frames
  - `long-stack-traces/desktop-async-long-stack-traces-component.ts` — `v8.promiseHooks`-based async stack-trace capture (desktop only); see below for why not `async_hooks`
  - `long-stack-traces/event-listener.ts` — `isEventListenerObject` type guard
  - `long-stack-traces/event-handlers-map.ts` — `MultiWeakMap` mapping `(target, type, handler)` to wrapped handlers
  - `long-stack-traces/add-long-stack-traces-patch-component.ts` — `MonkeyAroundComponent` that wraps handler args so each invocation records a stack frame
  - `long-stack-traces/event-target-remove-event-listener-patch-component.ts` — patches `removeEventListener` to remove the wrapped handler
  - `operations/file-system-adapter-queue-patch-component.ts` — patches `FileSystemAdapter.queue` (while either setting below is on) to log timed-out task details, and to log a queued operation's error at the `failedQueuedOperationLogLevel` (`Off` by default) and then throw it again. `Debug` goes through the `advanced-debug-mode:failed-queued-operations` debug namespace, not a bare `console.debug`, which the shared `no-console` config forbids and whose disable comment is restricted
  - `operations/file-system-adapter-things-happening-patch-component.ts` — patches `thingsHappening` to disable the long-running-task timeout
  - `notices/notice-logger-component.ts` — `NoticeLoggerComponent` (`MonkeyAroundComponent`): patches `Notice.prototype.setAutoHide` (first call per notice) and `setMessage` to log each notice's text with a local timestamp through the `advanced-debug-mode:notices` debug namespace, with the source the call stack names. See below
  - `notices/notice-source.ts` — pure helpers: classify a V8 stack frame (`plugin:<id>`, Obsidian's own scripts, native, other) and take the direct caller of the `Notice` API as the notice source (`Obsidian`, `<name> (<id>)` or `unknown`)
  - `memory/memory-monitor.ts` — pure helpers of the memory troubleshooting feature: `MemorySample`, the level from the thresholds, byte and status-bar formatting, the JSON-lines trail line, `MemoryHistory` (a bounded ring), the snapshot disk guard, and `getExposedGc`
  - `memory/memory-monitor-component.ts` — cross-platform facade: behind `Platform.isDesktop`, lazy-loads the desktop component and `require()`s `node:fs`, `node:os`, `node:path`, `node:process` and `node:v8`; reloads on settings change; keeps the once-per-session snapshot flag across those reloads; opens the history modal
  - `memory/desktop-memory-monitor-component.ts` — `DesktopMemoryMonitorComponent` (`MonkeyAroundComponent`): with `shouldMonitorMemory` on, samples `v8.getHeapStatistics()` and the RSS on an interval, updates the status-bar readout, appends the trail synchronously (one rotated backup), warns on a rising crossing and at critical writes one heap snapshot per session behind the disk guard; patches `app.commands.executeCommand` to name the last command in each sample. `takeHeapSnapshot` and `collectGarbage` work with the monitor off too
  - `memory/memory-history-modal.ts` — `MemoryHistoryModal`: the trail path, the growth rate and the latest 60 samples, newest first
  - `memory/memory-commands.ts` — `Take heap snapshot now`, `Write allocation profile now` (offered only while the sampler runs), `Show memory history` and `Force garbage collection` (offered only with `--js-flags=--expose-gc`)
  - `memory/allocation-profile.ts` — pure helpers: read a sampling heap profile and sum its bytes per source (the innermost plugin frame on each stack, else `Obsidian` or the script URL), and format the trail line
  - `memory/heap-profiler-client.ts` — `DebuggerHeapProfilerClient`: Chromium's sampling heap profiler driven over the DevTools protocol through `win.electron.remote.getCurrentWebContents().debugger`. See below
  - `styles/` — `main.scss` (plugin styles) and `scss.d.ts` (`SCSS` module type declaration)
- **`scripts/ignore-list-sources.ts`** — plugin-specific native wrapper patterns passed to the toolkit's `ignoreListSources` option by `build.ts` and `dev.ts`; shared debug and monkey-around patterns come from the toolkit.
- **The production build runs the toolkit's mobile-load check, which needs `@mnaoumov/obsidian-dev-toolkit` 14.1.0 or later.** Bundled `eruda` runs browser code at load: it calls `window.addEventListener`, and its browser test reads `typeof document == "object"` and `document.nodeType === 9`. Before 14.1.0 the check's sandbox `window` had no `EventTarget` methods and its `document` was a callable stand-in, so the build failed there although the plugin loads on a phone, and `scripts/build.ts` turned the check off.
- **`main` field** points to `src/main.ts` (Obsidian plugin source entry; built artifact is `dist/build/main.js`, not published to `npm`).

### Node.js built-ins are loaded only in the facade, behind `Platform.isDesktop`

No module in `src/` statically imports a `node:` built-in. `long-stack-traces-component.ts` loads `node:process` and `node:v8` with `require()` inside its `if (Platform.isDesktop)` block, next to the dynamic import of the desktop component. It then passes them down as the `nodeProcess` and `promiseHooks` constructor params. The two `desktop-` components only receive them.

**It is `require()`, not `import()`, because a dynamic `import()` of a `node:` module does not load in the real app.** `esbuild` leaves a dynamic `import()` of an external module as a native `import()`. The renderer then fails with `Failed to fetch dynamically imported module: node:async_hooks` (the module the facade loaded before it moved to `node:v8`), and the plugin does not load. The unit tests pass either way, because `vitest` resolves `node:` URLs. Only the desktop integration suite catches it. A `require()` stays `require("node:…")` in `main.js`, which is how the static imports were bundled before.

**The community directory's review does NOT honour the `desktop-` filename exemption.** `@mnaoumov/obsidian-dev-toolkit`'s shared `ESLint` config turns `import-x/no-nodejs-modules` and `obsidianmd/no-nodejs-modules` off for `src/**/desktop-*.ts`. The directory's runner has no such carve-out. Until 1.11.1 these two files kept their static `node:` imports under that exemption. The listing reported each one as a medium Security finding, and each cost 5 points. `obsidianmd/no-nodejs-modules` accepts a `require()` or a dynamic `import()` only when it sits lexically inside a `Platform.isDesktop` guard: an `if`, a ternary, a `&&`, or an early `return`/`throw` at the start of the function. It must be exactly `Platform.isDesktop`; `isDesktopApp` does not count. So:

- A new Node.js dependency is `require()`d in the facade's guarded block and injected, never imported where it is used.
- The facade's `import-x/no-nodejs-modules` and `@typescript-eslint/no-require-imports` disables are deliberate. `import-x` cannot see the guard, but the `obsidianmd` rule can, and the `obsidianmd` rule is the one the directory runs. The `obsidianmd` half cannot be waived at all, because the runner sets `eslint-comments/no-restricted-disable` over `obsidianmd/*`.
- The type comes from a type query (`typeof import('node:v8')`, `NodeJS.Process`), never from an `import type` declaration. The rule reports a type-only `ImportDeclaration` too.
- Tests may import `node:` modules statically to build the injected values. The directory did not flag the test files' static `node:` imports, so they are evidently outside its scan.

### Native DevTools: `win.electron.remote`, and panels switched through `DevToolsAPI.showPanel`

- **No `require('electron')`.** Obsidian's window setup (1.15.x `app.js`) sets `win.electron = require('electron')` and, when it has no `remote`, `remote = require('@electron/remote')`, for the main window and every pop-out. So the plugin reads `getCurrentWebContents()` off the window and stays clear of the Node.js built-ins rule above. `win.electron` is typed by `obsidian-typings` (`InteropElectronModule`), read as `Partial<...> | undefined` because it declares the module and its `remote` as always there, which holds only on desktop. The Electron `WebContents` members the plugin calls keep a local shape (`DevToolsWebContents`), since that is Electron's type, not Obsidian's.
- **Electron has no option to open DevTools on a panel.** The DevTools frontend's API for its host, `DevToolsAPI.showPanel(<id>)`, does it, run in `webContents.devToolsWebContents`. The ids were probed in the real renderer on 2026-11-27 by reading the selected `role="tab"` through the frontend's shadow roots: `elements`, `console`, `sources`, `network`, `timeline` (Performance), `heap-profiler` (Memory, `heap_profiler` selects it too) and `resources` (Application).
- **The switch is sent once `devtools-opened` fires**, before the frontend has drawn, and lands. The desktop integration test opens on Memory from closed DevTools, so it fails if that ever stops holding.
- Built from a behavior spec written from the public README of `Auto DevTools` (GPL-3.0) only, clean-room; its source was never opened.

### The patched `Error` forwards `prepareStackTrace` to the original class

With long stack traces on, `window.Error` is a `Proxy` over the patched `Error` function. The proxy sends every read, write, `defineProperty` and `delete` of `prepareStackTrace` to the original `Error`. Every other property stays on the patched class.

- **V8 consults `prepareStackTrace` on the realm's original `Error` only.** Before 1.11.3, a caller's `Error.prepareStackTrace = fn` landed on the patched class, and V8 never called it. `new Error().stack` and `Error.captureStackTrace()` returned the default string instead of what the formatter returned. `depd`'s `callSiteLocation` asks for the `CallSite` array, so `Local REST API` failed to load with `callSite.getFileName is not a function` (#4).
- **It is a proxy, not an accessor on the patched class.** A caller's `delete Error.prepareStackTrace` would remove an accessor and leave the formatter installed on the original `Error` for good. Reads cannot fall through the prototype chain either, because `assignWithNonEnumerableProperties` replaces the patched class's prototype with a merged copy.
- **The `stack` getter returns a non-string result unchanged.** Long stack traces only add frames to a formatted string, so a formatter that returns anything else gets its own result back.
- **Node and the Electron renderer differ here, so the unit tests cannot catch the `captureStackTrace` half.** Node's `prepareStackTrace` callback reads `globalThis.Error.prepareStackTrace`, so the old bug only showed in unit tests for `new Error().stack`. The desktop integration test runs the reporter's probe in the real renderer, and it failed on both APIs before the fix.

### Patched child error classes construct through their own native constructor

With long stack traces on, every `window` error class whose prototype descends from `Error.prototype` is replaced by a `PatchedChildError`. It builds the error with `Reflect.construct(OriginalChildError, arguments, new.target)` and then installs the same `stack` getter the base patch uses (`wrapErrorStack`).

- **Up to 1.13.0 it passed the child's arguments to the patched base `Error`.** That only fits `(message, options)` signatures. `AggregateError(errors, message)` became `Error(errors, message)`: `errors` was `undefined`, the array was stringified into `message`, and the real message was lost. `SuppressedError(error, suppressed, message)` lost `error` and `suppressed` the same way.
- **Only the constructor call changed; the prototype chain still runs through the patched base class**, so `error instanceof AggregateError` (the patched class) and `error instanceof Error` both hold.
- The desktop integration test checks a real `AggregateError` in the renderer, and fails on the old construction.

### The patched `Error.stackTraceLimit` is runtime-only and never saved

With long stack traces on, `Error.stackTraceLimit` reads and writes a field on the desktop component, not the setting. The setting is only where that field starts on load, with `0` meaning `Infinity`. Only the settings tab changes the saved value.

- **Up to 1.11.3 the setter saved every write through an async `editAndSave`, and the getter returned the setting.** Code that bumps the limit for a moment (`Error.stackTraceLimit += k; ...; -= k`) read the old value back before the save landed, so each round moved the setting down by `k`. In a real vault it reached `-33482`, a negative `splice` cut stack traces from the wrong end, and `data.json` was rewritten every few minutes.
- **Loading repairs such a value, on disk as well as in effect.** `PluginSettingsComponent.onLoadRecord` rewrites a stored `stackTraceLimit` that is not a whole number of 0 or more to the default (100), so `loadFromFile` sees the record differ from `data.json` and saves it once. The validator on `stackTraceLimit` stays for what the user types into the settings tab; on its own it only made the effective value the default, and `data.json` kept the bad number. The repair lives here, not in `obsidian-lib`'s base, because the base keeps invalid input on disk on purpose: a validator may fail on transient context, and rewriting every failed value would erase a setting the user configured.
- **Unload puts back the `stackTraceLimit` the original `Error` had at load**, not the setting.

### DevTools must not name this plugin as the source of other code's messages

DevTools links a console message to the top frame of its stack, skipping frames it has ignore-listed. This plugin puts frames on top of other code's calls: eruda's console replaces every `console.*` method with a wrapper, and the long stack traces wrap `addEventListener`, the timers and the `Promise` methods. Up to 1.14.2 DevTools named `plugin:advanced-debug-mode` as the source of every `console.debug` in the app, because eruda started at load on desktop too and wrapped `console` for good, even after unload.

- **eruda starts on desktop only when its button is first shown**, and `eruda.destroy()` on unload restores `console`. The desktop integration test checks that load leaves the `console.*` methods identical to a baseline read with the plugin disabled, and that unload takes eruda's wrappers off again, and it fails on the old eager start. It does not compare with `[native code]` at load, because `obsidian-integration-testing` 18 wraps the console methods itself to record them for failure reports. After unload the methods are not identical to the baseline either, because eruda's `restoreConsole` puts back `original.bind(console)`.
- **The bundle ships an ignore-list source map.** `scripts/ignore-list-sources.ts` extends the toolkit's shared defaults with eruda, file-system adapter patches and long-stack-trace wrappers. The toolkit preserves full development maps and adds `ignoreList`; production maps cover only ignored regions, without `sourcesContent` or names, using one synthetic `obsidian-dev-toolkit:ignored` source. Temporary external maps are removed. Eruda's pattern accepts both `webpack` URLs and the plugin URL prefix added to development sources.
- **The production bundle must end with `\n/* nosourcemap */`.** Both of Obsidian's loaders (the `plugin-script-root` protocol in the main process and the `eval` fallback in `app.js`) strip a `//# sourceMappingURL=data:application/json;base64,` line unless debug mode is on or the file ends with that marker.
- **Measured in Chrome's DevTools, not assumed.** A probe drove the real DevTools frontend headless over CDP: with no map, a `console.log` from `other.js` through a wrapper linked to the wrapper; with an ignore-list map it linked to `other.js`; and a map listing ONLY ignored sources still linked the bundle's own unmapped frames to the bundle. So the unmapped rest of the bundle needs no source entry. DevTools' rule is `StackTraceTopFrameLocation.updateLocation` in `front_end/models/bindings/DebuggerWorkspaceBinding.ts`: the first frame whose UI location is not ignore-listed.
- **Keep the patterns in step with the code.** A new module that wraps a native API belongs in `ignoreListSources`. A pattern that no longer matches anything fails silently, so check the built map's `sources` after renaming a wrapper module.

### Async long stack traces use `v8.promiseHooks`, and the hooks skip console evaluations

Until 1.11.3 the async capture used `async_hooks.createHook`, and while it was on, DevTools Console autocomplete came back empty.

- **The cause is V8's side-effect check, not a patched global.** DevTools asks for completions with `Runtime.evaluate` and `replMode: true` plus `throwOnSideEffect: true`. REPL mode wraps the expression in an async function, so the evaluation creates a promise, and every installed promise hook runs. V8 aborts the whole evaluation with `EvalError: Possible side-effect in debug-evaluate` on the hook's first write to any object that existed before the evaluation, and the completion list is empty. The abort cannot be caught inside the hook.
- **`async_hooks` cannot avoid that.** Node's own promise hook always writes its bookkeeping, whatever our callback does. So the component registers its own `init` / `before` / `after` through `v8.promiseHooks.createHook`. It keeps a `WeakMap` from promise to stack frame and a stack of executing promises. The parent of a promise with no V8 parent is the executing one, which is what Node's `triggerAsyncId` did.
- **The hooks return before writing while `$_` is in `globalThis`.** V8 installs the console's command-line API on the global for the duration of each console evaluation, the side-effect-free ones included, and removes it afterwards. The cost is that the promises created by the synchronous part of a typed-in console command get no async frame.
- **The unit tests cannot exercise the real hooks.** The unit suite runs in the `vmThreads` pool, and `v8.promiseHooks` see only the main context's promises, so the unit tests drive captured callbacks by hand. The desktop integration test sends DevTools' exact completion request over CDP to the real renderer, with the setting on. Without the guard it fails with the `EvalError`.

### Notices are logged from `Notice.prototype.setAutoHide`, not a replaced constructor

- **Obsidian's `Notice` constructor writes the text into `messageEl` and then calls `this.setAutoHide(duration)`** (read in 1.15.1's `app.js`). Patching that prototype method sees every notice: Obsidian's own code constructs its internal class directly, so replacing `obsidian.Notice` would only catch plugins that read it after the patch. `setAutoHide` is not in `obsidian.d.ts`; its type comes from `obsidian-typings` (`Notice.setAutoHide`), so the component takes `Notice.prototype` with no local type or cast.
- **Only the first `setAutoHide` per notice is logged** (a `WeakSet`), because a mouse leave calls it again. `setMessage` is public and logs every change.
- **It logs synchronously, unlike the `Notice logger` plugin it was ported from**, which watched the body with a `MutationObserver`. So the line sits beside the console messages around it, and the logger stack trace names the caller.
- The text goes in as a `%s` argument, never into the format string, so a `%` in a notice is not read as a placeholder.
- **The source is the DIRECT caller of the `Notice` API, never the first plugin frame further down.** A frame in Obsidian's scripts names Obsidian, and the scan stops there: plugins that monkey-patch Obsidian methods put bystander frames below Obsidian's. Obsidian's 'Failed to load plugin' notice is created in `enablePlugin` with this plugin's own `loadPlugin` patch beneath it, so walking past Obsidian would name `Advanced Debug Mode`. This plugin's leading frames (the logger) are skipped, and a stack with no plugin or Obsidian frame, such as a console command, says `unknown`, never a guess.
- **The stack is captured with `Error.captureStackTrace` on a plain object**, with the limit raised for the capture only, because with long stack traces on `Error` is the patched class, whose `stack` drops this plugin's frames and appends async ones.
- The cross-platform integration test constructs the real class and fails if the constructor stops calling `setAutoHide`.
- The module wraps no native API, so it is not in `scripts/ignore-list-sources.ts`: its log lines are this plugin's own messages.

### The memory trail is written synchronously, and snapshots default to the temp folder

- **The point of the trail is to outlive a renderer OOM**, which takes the console and every in-memory buffer with it. So each sample is an `appendFileSync`, never a buffered or async write: a renderer that dies right after a sample still leaves it on disk. One JSON object per line, so a file cut short still parses up to its last whole line.
- **The default diagnostics folder is under `os.tmpdir()`, not the vault or the plugin folder.** A snapshot is about the size of the used heap, gigabytes near the limit, and the vault, `.obsidian` included, is often synced or under version control.
- **The snapshot is guarded by free disk space** (twice the used heap plus 512 MB) and written once per session at critical, because `writeHeapSnapshot` blocks the renderer and needs memory itself; at the limit it can be the thing that tips the renderer over. The notice before it is given 100 ms to paint.
- **The desktop integration test is the only check that the real `v8` calls work** through the facade's guarded `require()`: it turns the monitor on with a 1 s interval, reads the status bar and the trail, and takes a real snapshot. Values crossing the eval bridge turn `undefined` into `null`, which the test accounts for.

### A full snapshot needs the used heap again as headroom, and the allocation sampler runs over `webContents.debugger`

- **A critical snapshot killed the renderer it was meant to diagnose.** In the owner's vault (65% critical threshold, 4.4 GB limit) 10 of 14 critical snapshots in 2026-12-08..10 left a 0-byte `.heapsnapshot`, each at the exact second the renderer died. `writeHeapSnapshot` builds the graph in the heap it describes, after a full GC, so `takeHeapSnapshot` now skips it when `heap_size_limit - used_heap_size` is below the used heap, says so in the trail (`snapshot skipped: heap headroom ...`) and writes an allocation profile instead while the sampler runs.
- **The sampler keeps collected objects** (`includeObjectsCollectedByMajorGC` / `MinorGC`): the vault's heap swung by about 1 GB every few seconds and the GC took it back each time, so a snapshot of what is held shows nothing of it. Each profile covers the window since the previous one (stop, then start again), and the automatic ones are rate-limited to one every 5 minutes.
- **The renderer cannot drive the profiler itself.** Its Node.js has no inspector agent, so it goes through `@electron/remote` to the main process's `webContents.debugger`. The client attaches only when nothing is attached, and detaches only what it attached.
- **Plugin scripts are named `app://obsidian.md/_plugin/<hash>/<url-encoded folder>?id=<id>` in a profile, not `plugin:<id>`.** The `plugin:<id>` form is the `eval` fallback's `sourceURL`. The first desktop integration run charged the probe plugin's 16 MB to `Obsidian` until the summary learned the `_plugin` form; that test fails if the naming changes again.

### Freezes cannot be attributed to a plugin: Chromium drops `plugin:` scripts from `long-animation-frame` entries

Probed on 2026-12-08 in a harness-owned desktop Obsidian 1.16.0 (Electron 43.8.9, Chrome 150), not assumed:

- **`long-animation-frame` and `longtask` are both supported, and a plugin's busy-wait yields a frame of the right length.**
- **The frame's `scripts` array is empty for plugin code.** A timer set by a real plugin, and a `new Function` tagged `//# sourceURL=plugin:fake-plugin`, each gave a 200 ms frame with `scripts: []`. A timer from code evaluated over CDP, with no source URL, did get its script entry (`invoker: TimerHandler:setTimeout`, `sourceURL: ""`). Both of Obsidian's loaders name a plugin's script `plugin:<id>`, so Chromium leaves every plugin's code out of the report.
- **So the monitor attributes only what Chromium names**, mostly Obsidian's own `app://obsidian.md/` scripts, records the rest as `Not attributed`, and keeps the last command beside it. The `plugin:<id>` branch of the classifier stays, for a runtime that ever reports one.
- **The desktop integration test pins this**: it asserts that a probe plugin's freeze reads `Not attributed`. If a later Chromium names the plugin, that test fails, and the setting text, the modal intro and the demo-vault note must change with it.
- Android WebView was not probed (it needs the emulator); its plugins load under the same `plugin:<id>` URL. iOS reports neither entry type, which the setting says.
- Timing every callback through wrappers to name its plugin was considered and refused: it slows every callback and duplicates the long-stack-trace patches. A CPU profile is the tool for naming the plugin.

### Plugin load delays rely on Obsidian loading plugins one at a time, before everything else

Read in Obsidian 1.15.0's `app.js` (`Plugins.initialize` / `enablePlugin` / `loadPlugin`, and the app's startup sequence), not assumed:

- **`Plugins.initialize` runs `for (const id of community-plugins.json) await this.enablePlugin(id)`**, and `loadPlugin` awaits `plugin.load()`, which awaits `onload`. So plugins load strictly in file order, one at a time, and a patch on the `app.plugins` instance installed by the first plugin's `onload` is in place for every later one. `PluginLoadDelaysComponent` is added straight after the settings load in `onloadImpl` for that reason.
- **The whole plugin loop runs before `vault.load()`, `metadataCache.initialize()` and `workspace.loadLayout()`**, each awaited and each called through its instance. So an async delay does not let other plugins load in the meantime, and the layout never becomes ready before a plugin is set up; what keeps running is what earlier plugins already started. The two startup patches are installed only while `layoutReady` is false.
- **The order is kept by rebuilding the `enabledPlugins` `Set`** with this plugin first, then `saveConfig()`. Obsidian writes `Array.from(enabledPlugins)`, and `enablePluginAndSave` adds a new id at the end AFTER its `onload`, so the order survives every later save. When the user has just enabled this plugin, its id is not in the set yet, so it is added here and Obsidian's own add is a no-op.
- **The Reload button awaits `saveConfig()` before `app:reload`**, because the order fix is saved without waiting and `app:reload` is a bare `window.location.reload()`.
- **A delay over 3 s at startup shows Obsidian's own "plugin is taking long" message** with a Disable button on the loading screen. That is Obsidian's timer in `initialize`, not ours.
- The integration test covers the `loadPlugin` path with a probe plugin it writes into the vault. The startup patches and the load-first notice have unit tests only, because the harness has no reload step.

### Plugin load times are timed inside the load-delay patch, so a delay never counts

- **Evaluation and onload split where Obsidian registers the plugin.** Obsidian 1.15's `loadPlugin` reads `main.js` (the `plugin-script-root` protocol, or the adapter and `eval`), runs it, constructs the plugin, sets `this.plugins[<id>]`, and only then awaits `plugin.load()` and `loadCSS()`. So `measureLoad` puts a one-shot, non-enumerable accessor on `app.plugins.plugins[<id>]` before calling Obsidian's load; its setter takes the time and turns the key back into a plain data property. Evaluation includes the constructor; onload includes the stylesheet. A load that never registers (no manifest, a script that throws) records `null` and the trap is removed in `finally`. The desktop integration test's probe busy-waits at the top level of its `main.js` and in `onload`, and checks each half.

- **One `loadPlugin` patch, not two.** `PluginLoadDelaysComponent.loadPlugin` wraps only Obsidian's own load (`fallback()`) in the timer and puts the delay outside it, before or after. A second, separate patch would nest around or inside the delay patch depending on install order, and the outer one would count the delay as the plugin's time.
- **It needs the same load order as the delays**: only plugins loading after this one pass through the patch, so `ensureLoadsFirst` runs while the delays, the measurement or `Load first` is on, and the notice at startup names what was not delayed, not measured, or both; with only `Load first` on it says the plugins were not observed.
- **The time to layout ready is `performance.now()` at layout ready**, the time since the window started loading. It includes the startup delays this plugin added, which the report states separately (`appliedDelayInMilliseconds`).
- **Loads after layout ready are recorded too, apart from the startup** (`isStartup: false`), and listed under `Loaded since the startup`. The integration harness has no reload step, so this is the path the desktop integration test drives: a probe plugin with a 300 ms busy-wait `onload` and a 3000 ms delay must be measured at 300 ms or more and under 3000 ms. The margin is wide on purpose: loading the probe once took 692 ms on a busy machine. The test closes its modal through the dimmed background, because Obsidian 1.15 has no `.modal-close-button`, and a modal left open covers the views the next suites click.
- **The history is written synchronously**, like the memory trail, one JSON object per line, and only on desktop; a write failure is logged and the startup still reported.

### The "Debug switches" and "Plugin debug messages" groups rebuild themselves when their lists change

- **Obsidian renders the definitions it stored at `addSettingTab`.** `openTab` calls `renderTab()`, which renders the cached `settingItems`. `getSettingDefinitions()` runs again only on `update()`. So a switch a plugin registers, or a plugin installed, after this plugin loaded would never get a row.
- **`typescript-lib` has no registration event**, only `onDebugSwitchChanged`. So each switch row's `render` compares the registry's ids with the ids the definitions were built from, and on a mismatch schedules one `refresh()` (= `update()`) right after the render. Each plugin row does the same against the installed plugins' ids. The desktop integration test registers a switch through the shared state slot, as another plugin's copy of the library does, and failed before this.
- **The component skips its own saves by context.** `DebugSwitchesComponent` saves with its own `editAndSave` context and ignores `saveSettings` events carrying it. A save from anywhere else, such as the demo vault's `configureCommunityPlugin`, applies only the entries it changed. Re-applying on its own saves would race its async listener and could flip a switch back.

## Testing notes

### The mobile screenshot capture suite

The four mobile frames are captured by **two different routes**, and which route a frame takes is a decision about that frame rather than a style choice:

- **Frames 1, 2 and 3 capture the PAGE** (`captureObsidianScreenshot`), which is byte-reproducible apart from frame 1's stack-trace content: no status bar and no clock, so re-capturing an unchanged frame leaves no diff.
- **Frame 4 captures the DEVICE** (`captureDeviceScreenshot`) with the soft keyboard raised first, because the command palette is a focused field over nothing. A page capture cannot show a keyboard: it drives Appium in the WebView context, so it photographs the page, and the IME is a system window that is not part of the page. `paintOutStatusBar` (from `obsidian-integration-testing`) then fills the status-bar band, whose clock, battery and radio icons change on every run, with the flat color under it, measured at 48px on the `obsidian_screenshots` AVD, so the device frame is byte-reproducible too. The harness refuses to paint a band whose bottom row is not one flat color, so a stale height fails the capture instead of painting over the app. Do not put it back on the page capture.
- **Frame 2 ends on a focused field and still keeps the page capture. That is measured, not an oversight.** Raising the keyboard over the console was implemented and run: the keyboard came up and covered the console's output panel, the eval field and the Execute button — everything the caption promises — leaving a tab strip above an empty white panel. The console is an overlay Obsidian does not lift for the IME the way it lifts its own modals, so the answer has nowhere to go. A keyboard makes this frame strictly worse, so it does not get one.
  - Worth knowing if it is ever revisited: the console's field lives in the dev-tools **shadow root**, and `raiseSoftKeyboard` resolves its selector with `document.querySelector`, which does not reach inside one. The recipe is still reachable without a harness change — `resolveSoftKeyboardTapPoints`, `tapDevice` and `checkIsSoftKeyboardUp` are all published, so only the geometry read has to be local and shadow-piercing. It was built that way, and the frame it produced is what settled the question.
- **Raising the keyboard takes TWO things**, which is why both belong to `obsidian-integration-testing` rather than being copied in here. The AVD is built with a hardware keyboard attached, so Android suppresses the on-screen one entirely — `withSoftKeyboardEnabled` lifts that for the duration of a shot and restores the device exactly, including restoring a setting that had never been written, which takes a delete rather than a write. And a WebView will not ask for an IME on programmatic focus alone: a real touch has to land on the field, and then the lift has to be proved geometrically, because nothing in the page reports the keyboard — `innerHeight`, `visualViewport` and the modal container all keep their full height with it shown.
- **A passing lift check is not the same as a good frame**, which is what frame 2 cost to learn. The check asks whether the FIELD moved clear of the bottom; it cannot tell you the keyboard covered the thing the shot is evidence for. So a switched frame is looked at, every time, and not merely measured.
