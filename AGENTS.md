# AGENTS.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-advanced-debug-mode/issues/new/choose), not as blank issues.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-advanced-debug-mode/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the plugin version, the Obsidian version and your operating system.

## Topic Files: Read One Before the Work It Names

This file holds only what every edit here needs. The rest is in `docs/agents/`, which the documentation site does not include. When a line below matches your work, read its file before you start:

1. **`src/long-stack-traces/`, or anything that replaces `Error`, a timer, a `Promise` method or `addEventListener`**: [long-stack-traces.md](docs/agents/long-stack-traces.md)
2. **`src/dev-tools/`, `scripts/ignore-list-sources.ts`, a DevTools console that names this plugin as a source, a failed mobile-load check of the build, or a new or renamed module that wraps a native API**: [dev-tools.md](docs/agents/dev-tools.md)
3. **`src/cpu-profile/`, `src/diagnostics/renderer-debugger.ts`, `src/diagnostics/profiler-lease.ts`, or any other use of `webContents.debugger`**: [cpu-profile.md](docs/agents/cpu-profile.md)
4. **`src/freeze-monitor/` or `src/freeze-profiler/`, and a test that waits for a freeze**: [freeze-monitor.md](docs/agents/freeze-monitor.md)
5. **`src/stall-capture/`**: [stall-capture.md](docs/agents/stall-capture.md)
6. **`src/memory/`**: [memory.md](docs/agents/memory.md)
7. **`src/diagnostics/` (the logs, the command activity), a trail or a file the plugin writes, or `src/performance-report/`**: [logs-and-reports.md](docs/agents/logs-and-reports.md)
8. **`src/plugin-load-delays/`, `src/plugin-load-times/` or `src/startup-bisect/`**: [plugin-loading.md](docs/agents/plugin-loading.md)
9. **`src/settings/`, `src/debug-controls/` or `src/plugin-debug-messages/`**: [settings.md](docs/agents/settings.md)
10. **`src/notices/`**: [notices.md](docs/agents/notices.md)
11. **`src/operations/`**: [operations.md](docs/agents/operations.md)
12. **An integration test that opens a modal or copies to the clipboard**: [tests.md](docs/agents/tests.md)
13. **A mobile screenshot of the listing**: [screenshots.md](docs/agents/screenshots.md)

**New text goes into a topic file, never here.** A new topic gets a line above in the same commit. AI coding tools load this whole file into every session, so it stays under 40000 characters.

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

**`.github/workflows/ci.yml` runs the gate, then `npm run docs:build`, on every push to `main` and every pull request**, so a documentation page that does not build fails there and not after a release. It calls the toolkit's `obsidian-plugin-ci.yml`.

## Architecture

- **Root config files** are thin re-exports — actual logic lives in `scripts/` (`eslint.config.mts` → `scripts/eslint-config.ts`, etc.).
- **`src/`** — plugin source, grouped by subject (`settings/`, `debug-controls/`, `plugin-debug-messages/`, `dev-tools/`, `operations/`, `long-stack-traces/`); `demo-vault/` holds the demo-vault and screenshot suites. Tests stay beside their source files:
  - `main.ts` — Obsidian entry point (imports the stylesheet, default-exports `Plugin`)
  - `plugin.ts` — `Plugin extends PluginBase`; `onloadImpl` wires up all child components (settings, settings tab, DevTools, command handler, long-running tasks, error stack-trace limit, long stack traces). `getGitHubRepo()` makes the base class register `Report a bug`, `Request a feature` and `Start a discussion`, and passing `commandHandlerComponent` to `PluginSettingsTabComponent` gives the settings tab its command palette switches; the toolkit's lint requires both
  - `styles/` — `main.scss` (plugin styles) and `scss.d.ts` (`SCSS` module type declaration)
- **`main` field** points to `src/main.ts` (Obsidian plugin source entry; built artifact is `dist/build/main.js`, not published to `npm`).

What each other file under `src/` does stands at the top of the topic file of its folder.

### Node.js built-ins are loaded only in the facade, behind `Platform.isDesktop`

No module in `src/` statically imports a `node:` built-in. `long-stack-traces-component.ts` loads `node:process` and `node:v8` with `require()` inside its `if (Platform.isDesktop)` block, next to the dynamic import of the desktop component. It then passes them down as the `nodeProcess` and `promiseHooks` constructor params. The two `desktop-` components only receive them.

**It is `require()`, not `import()`, because a dynamic `import()` of a `node:` module does not load in the real app.** `esbuild` leaves a dynamic `import()` of an external module as a native `import()`. The renderer then fails with `Failed to fetch dynamically imported module: node:async_hooks` (the module the facade loaded before it moved to `node:v8`), and the plugin does not load. The unit tests pass either way, because `vitest` resolves `node:` URLs. Only the desktop integration suite catches it. A `require()` stays `require("node:…")` in `main.js`, which is how the static imports were bundled before.

**The community directory's review does NOT honour the `desktop-` filename exemption.** `@mnaoumov/obsidian-dev-toolkit`'s shared `ESLint` config turns `import-x/no-nodejs-modules` and `obsidianmd/no-nodejs-modules` off for `src/**/desktop-*.ts`. The directory's runner has no such carve-out. Until 1.11.1 these two files kept their static `node:` imports under that exemption. The listing reported each one as a medium Security finding, and each cost 5 points. `obsidianmd/no-nodejs-modules` accepts a `require()` or a dynamic `import()` only when it sits lexically inside a `Platform.isDesktop` guard: an `if`, a ternary, a `&&`, or an early `return`/`throw` at the start of the function. It must be exactly `Platform.isDesktop`; `isDesktopApp` does not count. "At the start" is literal: the preview scan of 2026-12-21 flagged `node:os` and `node:path` in the stall capture, whose `if (!Platform.isDesktop) return` came after an `if (override) return` branch, although the local lint passed. Put the guarded loads in a method whose first statement is the guard. So:

- A new Node.js dependency is `require()`d in the facade's guarded block and injected, never imported where it is used.
- The facade's `import-x/no-nodejs-modules` and `@typescript-eslint/no-require-imports` disables are deliberate. `import-x` cannot see the guard, but the `obsidianmd` rule can, and the `obsidianmd` rule is the one the directory runs. The `obsidianmd` half cannot be waived at all, because the runner sets `eslint-comments/no-restricted-disable` over `obsidianmd/*`.
- The type comes from a type query (`typeof import('node:v8')`, `NodeJS.Process`), never from an `import type` declaration. The rule reports a type-only `ImportDeclaration` too.
- Tests may import `node:` modules statically to build the injected values. The directory did not flag the test files' static `node:` imports, so they are evidently outside its scan.

### The app shows a plugin's name as code and no id; plain text for an issue or a file keeps the id

- **In a notice or a modal, a plugin is `appendCodeBlock(element, name)`**, falling back to the id only when the plugin is not installed. `Obsidian`, `Garbage collection` and `Other scripts` stay plain text. The `append...` helpers in `freeze-blame.ts` and `allocation-profile.ts` do this.
- **The `format...` helpers beside them give `<name> (<id>)`** (or `plugin:<id>` in the allocation summary) for the copied reports, the trails and the console, where the id is what a reader looks up. Do not put their result in the UI.
- **A button's label with a name in it goes in a `span`.** A button is a flex box, so the space between bare text and the code element is dropped when both sit directly in it.

## Rules that hold in every edit

The reasons and the measurements are in the topic file each rule links.

1. Every patch, listener and debugger attachment is undone on unload, and an original comes back in place of its wrapper ([long-stack-traces.md](docs/agents/long-stack-traces.md)).
2. The window has one debugger attachment and one `Profiler` recording. Take them only through `acquireDebuggerAttachment` and the functions of `src/diagnostics/profiler-lease.ts` ([cpu-profile.md](docs/agents/cpu-profile.md)).
3. Never `require('electron')`: read `win.electron.remote` ([dev-tools.md](docs/agents/dev-tools.md)).
4. Every trail, report, profile and snapshot goes into the folder `LogsComponent` gives; the memory monitor and the stall watchdog write there themselves, the watchdog from the main process. Only files the plugin wrote by itself are ever deleted ([logs-and-reports.md](docs/agents/logs-and-reports.md)).
5. The changed `Error.stackTraceLimit` is never saved ([long-stack-traces.md](docs/agents/long-stack-traces.md)).
6. Never compare a recorded freeze with the exact length of the probe that caused it ([freeze-monitor.md](docs/agents/freeze-monitor.md)).
