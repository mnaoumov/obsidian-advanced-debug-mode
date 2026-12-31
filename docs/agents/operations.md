# File operations, their timeouts and the shared abort

## The files under `src/`

- `operations/abort-shared-operation.ts` — `abortSharedOperation`: fires `@mnaoumov/typescript-lib`'s app-wide `ResettableAbortController` with a `SilentError` reason and reports that the abort was signalled
- `operations/long-running-tasks-component.ts` — coordinates the two `FileSystemAdapter` patches and reloads them on settings change
- `operations/abort-shared-operation-command.ts` — `GlobalCommandHandler` firing the app-wide shared abort; the hotkey-bindable form of the console's `globalThis[Symbol.for('@mnaoumov/typescript-lib/state')].values.sharedAbortController.value.abort()`
- `operations/file-system-adapter-queue-patch-component.ts` — patches `FileSystemAdapter.queue` (while either setting below is on) to log timed-out task details, and to log a queued operation's error at the `failedQueuedOperationLogLevel` (`Off` by default) and then throw it again. `Debug` goes through the `advanced-debug-mode:failed-queued-operations` debug namespace, not a bare `console.debug`, which the shared `no-console` config forbids and whose disable comment is restricted
- `operations/file-system-adapter-things-happening-patch-component.ts` — patches `thingsHappening` to disable the long-running-task timeout
