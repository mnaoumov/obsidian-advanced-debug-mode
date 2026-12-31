# The notice log

## The files under `src/`

- `notices/notice-logger-component.ts` — `NoticeLoggerComponent` (`MonkeyAroundComponent`): patches `Notice.prototype.setAutoHide` (first call per notice) and `setMessage` to log each notice's text with a local timestamp through the `advanced-debug-mode:notices` debug namespace, with the source the call stack names. See below
- `notices/notice-source.ts` — pure helpers: classify a V8 stack frame (`plugin:<id>`, Obsidian's own scripts, native, other) and take the direct caller of the `Notice` API as the notice source (`Obsidian`, `<name> (<id>)` or `unknown`)

## Notices are logged from `Notice.prototype.setAutoHide`, not a replaced constructor

- **Obsidian's `Notice` constructor writes the text into `messageEl` and then calls `this.setAutoHide(duration)`** (read in 1.15.1's `app.js`). Patching that prototype method sees every notice: Obsidian's own code constructs its internal class directly, so replacing `obsidian.Notice` would only catch plugins that read it after the patch. `setAutoHide` is not in `obsidian.d.ts`; its type comes from `obsidian-typings` (`Notice.setAutoHide`), so the component takes `Notice.prototype` with no local type or cast.
- **Only the first `setAutoHide` per notice is logged** (a `WeakSet`), because a mouse leave calls it again. `setMessage` is public and logs every change.
- **It logs synchronously, unlike the `Notice logger` plugin it was ported from**, which watched the body with a `MutationObserver`. So the line sits beside the console messages around it, and the logger stack trace names the caller.
- The text goes in as a `%s` argument, never into the format string, so a `%` in a notice is not read as a placeholder.
- **The source is the DIRECT caller of the `Notice` API, never the first plugin frame further down.** A frame in Obsidian's scripts names Obsidian, and the scan stops there: plugins that monkey-patch Obsidian methods put bystander frames below Obsidian's. Obsidian's 'Failed to load plugin' notice is created in `enablePlugin` with this plugin's own `loadPlugin` patch beneath it, so walking past Obsidian would name `Advanced Debug Mode`. This plugin's leading frames (the logger) are skipped, and a stack with no plugin or Obsidian frame, such as a console command, says `unknown`, never a guess.
- **The stack is captured with `Error.captureStackTrace` on a plain object**, with the limit raised for the capture only, because with long stack traces on `Error` is the patched class, whose `stack` drops this plugin's frames and appends async ones.
- The cross-platform integration test constructs the real class and fails if the constructor stops calling `setAutoHide`.
- The module wraps no native API, so it is not in `scripts/ignore-list-sources.ts`: its log lines are this plugin's own messages.
