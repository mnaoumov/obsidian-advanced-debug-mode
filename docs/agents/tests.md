# Integration tests: the modal under test and the clipboard

## A test drives the modal it opened, never the first `.prompt` in the document

- **A document-wide `.prompt` query matches the OLDEST prompt in the DOM**, which can be one an earlier pick or suite left closing. The `Toggle debug messages for a plugin` test typed its query there while the new picker kept every plugin listed, and its narrowing wait ran out on a loaded machine only.
- **So snapshot the modal containers before running the command, and take the new one that is not `is-closing`** (`plugin-debug-messages.cross-platform.integration.test.ts`); read its input and its `.suggestion-item`s through it, and wait for that element to disconnect or turn `is-closing` to see it close.
- **A longer timeout is not the fix.** Obsidian's `SuggestModal` filters synchronously from its input's `input` handler (read in 1.16.2's `app.js`), so a narrowing that does not happen at once is looking at the wrong list. The six waits of one `evalInObsidian` closure also share its 30 s cap (`DEFAULT_EVAL_CAP_IN_MILLISECONDS`).

## A clipboard write is faked on the clipboard object, not on `navigator`

- **The OS clipboard needs a focused window**, which an integration run does not guarantee, so a test of a command that copies replaces `writeText` for the run and reads back what it was given.
- **`navigator.clipboard` cannot be redefined in the Electron renderer**, so the fake goes on `activeWindow.navigator.clipboard` itself with `Object.defineProperty(clipboard, 'writeText', ...)`, and is removed with `Reflect.deleteProperty` afterwards (`copy-performance-report.cross-platform.integration.test.ts`).
- The command writes through `activeWindow.navigator.clipboard`, never the bare `navigator`, which `n/no-unsupported-features/node-builtins` flags.
