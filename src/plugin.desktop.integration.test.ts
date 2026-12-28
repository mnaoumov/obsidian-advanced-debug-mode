// Merges the `ProvidedContext` augmentation, without which `inject('obsidianTransport')` below is a TS2345. The subpath is types-only, so it is a reference rather than an import.
/// <reference types="obsidian-integration-testing/vitest/typings" />
import { get } from 'node:http';
import { evalInObsidian } from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';
import {
  describe,
  expect,
  inject,
  it
} from 'vitest';

describe('Desktop Integration', () => {
  it('should load plugin on Desktop', () => {
    const vault = getTemporaryVault();
    expect(vault.path).toBeTruthy();
  });

  it('should have plugin loaded and enabled', async () => {
    const result = await evalInObsidian({
      callback({ app }) {
        const plugin = app.plugins.getPlugin('advanced-debug-mode');
        return {
          isEnabled: !!plugin,
          isLoaded: !!plugin?._loaded
        };
      }
    });

    expect(result.isEnabled).toBe(true);
    expect(result.isLoaded).toBe(true);
  });

  it('should leave console methods untouched until the dev tools button is asked for, and restore them on unload', async () => {
    interface ConsoleMethodsResult {
      readonly isUntouchedAfterLoad: boolean;
      readonly isUntouchedAfterToggle: boolean;
      readonly isUntouchedAfterUnload: boolean;
    }

    const result = await evalInObsidian({
      async callback({ app }): Promise<ConsoleMethodsResult> {
        const pluginId = 'advanced-debug-mode';
        const methodNames = ['debug', 'log', 'warn', 'error'];

        // Eruda's console wraps every `console.*` method, and DevTools then links each message to this plugin. On desktop
        // it must not exist until its button is asked for, and unloading the plugin must take its wrappers off again.
        // The load check compares with a baseline read while the plugin is disabled, not with `[native code]`, because
        // the test harness wraps the console methods itself to record them for failure reports.
        await app.plugins.disablePlugin(pluginId);
        const baseline = methodNames.map((methodName): unknown => Reflect.get(console, methodName));

        function isConsoleSameAsBaseline(): boolean {
          return methodNames.every((methodName, index) => Reflect.get(console, methodName) === baseline[index]);
        }

        // Eruda's wrapper is a plain function. Its `restoreConsole` puts back `original.bind(console)`, not the original
        // itself, and a bound function prints as `[native code]` whatever it wraps.
        function hasNoErudaWrapper(): boolean {
          return methodNames.every((methodName) => Function.prototype.toString.call(Reflect.get(console, methodName)).includes('[native code]'));
        }

        await app.plugins.enablePlugin(pluginId);
        const isUntouchedAfterLoad = isConsoleSameAsBaseline();
        app.commands.executeCommandById(`${pluginId}:toggle-dev-tools-button`);
        const isUntouchedAfterToggle = hasNoErudaWrapper();
        app.commands.executeCommandById(`${pluginId}:toggle-dev-tools-button`);
        await app.plugins.disablePlugin(pluginId);
        const isUntouchedAfterUnload = hasNoErudaWrapper();
        await app.plugins.enablePlugin(pluginId);
        return { isUntouchedAfterLoad, isUntouchedAfterToggle, isUntouchedAfterUnload };
      }
    });

    expect(result).toEqual({ isUntouchedAfterLoad: true, isUntouchedAfterToggle: false, isUntouchedAfterUnload: true });
  });

  it('should have patched Error class for long stack traces', async () => {
    const result = await evalInObsidian({
      callback() {
        const error = new Error('integration test');
        return {
          hasStack: !!error.stack,
          message: error.message
        };
      }
    });

    expect(result.message).toBe('integration test');
    expect(result.hasStack).toBe(true);
  });

  it('should include long stack trace separators in async errors', async () => {
    interface AsyncErrorResult {
      readonly hasLongStackTrace: boolean;
      readonly stack: string;
    }

    const result = await evalInObsidian({
      async callback({ app }): Promise<AsyncErrorResult> {
        const pluginId = 'advanced-debug-mode';

        // Enable async long stack traces the way a real user would — persist the setting and reload the plugin so it re-reads it and activates the async-hooks tracking that links stack frames across `await` boundaries.
        await reloadWithAsyncLongStackTraces(true);

        try {
          // Production-style async code: an error created after awaiting a delay.
          await sleep(10);
          const error = new Error('async error');
          return {
            hasLongStackTrace: !!error.stack?.includes('at ---'),
            stack: error.stack ?? ''
          };
        } finally {
          // Restore the default so the remaining tests run unaffected.
          await reloadWithAsyncLongStackTraces(false);
        }

        async function reloadWithAsyncLongStackTraces(shouldIncludeAsyncLongStackTraces: boolean): Promise<void> {
          const plugin = app.plugins.getPlugin(pluginId);
          if (plugin) {
            await plugin.saveData({ shouldIncludeAsyncLongStackTraces });
          }
          await app.plugins.disablePlugin(pluginId);
          await app.plugins.enablePlugin(pluginId);
        }
      }
    });

    expect(result.hasLongStackTrace).toBe(true);
  });

  // The frames are deferred `Error.captureStackTrace` objects, formatted only when an error's stack is read, so this checks that
  // the real renderer still prints every scheduling step, and the function that took it.
  it('should name each scheduling step of a callback chain in an error stack', async () => {
    const stack = await evalInObsidian({
      async callback(): Promise<string> {
        async function scheduleTimeoutFromThen(): Promise<string> {
          return await new Promise<string>((resolve) => {
            activeWindow.setTimeout(() => {
              resolve(new Error('chained').stack ?? '');
            }, 0);
          });
        }

        // Built here rather than imported, because the callback runs in the page.
        async function scheduleThen(): Promise<string> {
          return await Promise.resolve(0).then(scheduleTimeoutFromThen);
        }

        return await scheduleThen();
      }
    });

    expect(stack).toContain('at --- setTimeout --- (0)');
    expect(stack).toContain('scheduleTimeoutFromThen');
    expect(stack).toContain('at --- Promise.then --- (0)');
    expect(stack).toContain('scheduleThen');
  });

  // The native `removeEventListener` knows only the function that is really attached, so this fails when the plugin
  // leaves its wrappers behind.
  it('should let a listener added with long stack traces on be removed after the plugin is disabled', async () => {
    interface ListenerCalls {
      readonly capture: number;
      readonly function: number;
      readonly object: number;
      readonly once: number;
      readonly signal: number;
    }

    interface ListenerCallsResult {
      readonly afterDisable: ListenerCalls;
      readonly afterRemoval: ListenerCalls;
      readonly whileEnabled: ListenerCalls;
    }

    const result = await evalInObsidian({
      async callback({ app }): Promise<ListenerCallsResult> {
        const pluginId = 'advanced-debug-mode';
        const eventType = 'advanced-debug-mode-listener-probe';
        const calls = { capture: 0, function: 0, object: 0, once: 0, signal: 0 };
        const abortController = new AbortController();

        function count(name: keyof typeof calls): void {
          calls[name]++;
        }

        function functionListener(): void {
          count('function');
        }

        function captureListener(): void {
          count('capture');
        }

        const objectListener: EventListenerObject = {
          handleEvent(): void {
            count('object');
          }
        };

        activeDocument.addEventListener(eventType, functionListener);
        activeDocument.addEventListener(eventType, captureListener, { capture: true });
        activeDocument.addEventListener(eventType, objectListener);
        activeDocument.addEventListener(eventType, () => {
          count('once');
        }, { once: true });
        activeDocument.addEventListener(eventType, () => {
          count('signal');
        }, { signal: abortController.signal });

        activeDocument.dispatchEvent(new Event(eventType));
        const whileEnabled = { ...calls };

        await app.plugins.disablePlugin(pluginId);
        try {
          activeDocument.dispatchEvent(new Event(eventType));
          const afterDisable = { ...calls };

          activeDocument.removeEventListener(eventType, functionListener);
          activeDocument.removeEventListener(eventType, captureListener, true);
          activeDocument.removeEventListener(eventType, objectListener);
          abortController.abort();
          activeDocument.dispatchEvent(new Event(eventType));

          return { afterDisable, afterRemoval: calls, whileEnabled };
        } finally {
          await app.plugins.enablePlugin(pluginId);
        }
      }
    });

    const afterDisable: ListenerCalls = { capture: 2, function: 2, object: 2, once: 1, signal: 2 };
    expect(result).toEqual({
      afterDisable,
      afterRemoval: afterDisable,
      whileEnabled: { capture: 1, function: 1, object: 1, once: 1, signal: 1 }
    });
  });

  it('should keep AggregateError errors and message with long stack traces on', async () => {
    const result = await evalInObsidian({
      callback() {
        const error = new AggregateError([new Error('first child'), new TypeError('second child')], 'aggregate message');
        return {
          childMessages: Array.isArray(error.errors) ? error.errors.map((child: unknown) => (child as Error).message) : null,
          isAggregateError: error instanceof AggregateError,
          // A native `AggregateError` inherits from the native `Error`; the patched one inherits from the native `AggregateError`.
          isPatched: Object.getPrototypeOf(AggregateError) !== Error,
          message: error.message,
          stackHeader: error.stack?.split('\n', 1)[0]
        };
      }
    });

    expect(result).toEqual({
      childMessages: ['first child', 'second child'],
      isAggregateError: true,
      isPatched: true,
      message: 'aggregate message',
      stackHeader: 'AggregateError: aggregate message'
    });
  });

  it('should pass CallSite arrays from a caller-installed Error.prepareStackTrace through both stack APIs', async () => {
    interface StructuredStackProbeResult {
      readonly firstFrameHasGetFileName: boolean;
      readonly isArray: boolean;
      readonly prepareStackTraceCallCount: number;
    }

    interface StackHolder {
      readonly stack?: unknown;
    }

    // The probe `depd` (and so `Local REST API`) relies on: a formatter that returns the CallSite array.
    const result = await evalInObsidian({
      callback(): Record<string, StructuredStackProbeResult> {
        const hasOwnPrepareStackTrace = Object.hasOwn(Error, 'prepareStackTrace');
        const previousPrepareStackTrace = Error.prepareStackTrace;
        let prepareStackTraceCallCount = 0;
        const results: Record<string, StructuredStackProbeResult> = {};
        try {
          Error.prepareStackTrace = (_error, callSites): NodeJS.CallSite[] => {
            prepareStackTraceCallCount++;
            return callSites;
          };

          prepareStackTraceCallCount = 0;
          results['new Error().stack'] = describeStack(new Error('structured-stack probe').stack);

          prepareStackTraceCallCount = 0;
          const target: StackHolder = {};
          Error.captureStackTrace(target);
          results['Error.captureStackTrace()'] = describeStack(target.stack);
        } finally {
          if (hasOwnPrepareStackTrace) {
            Error.prepareStackTrace = previousPrepareStackTrace;
          } else {
            Reflect.deleteProperty(Error, 'prepareStackTrace');
          }
        }
        return results;

        function describeStack(stack: unknown): StructuredStackProbeResult {
          return {
            firstFrameHasGetFileName: Array.isArray(stack) && typeof (stack[0] as Partial<NodeJS.CallSite> | undefined)?.getFileName === 'function',
            isArray: Array.isArray(stack),
            prepareStackTraceCallCount
          };
        }
      }
    });

    const expected: StructuredStackProbeResult = { firstFrameHasGetFileName: true, isArray: true, prepareStackTraceCallCount: 1 };
    expect(result).toEqual({
      'Error.captureStackTrace()': expected,
      'new Error().stack': expected
    });
  });

  it('should keep DevTools Console autocomplete working with async long stack traces on', async () => {
    interface CdpRemoteObject {
      readonly description?: string;
      readonly subtype?: string;
    }

    interface CdpResponse {
      readonly id: number;
      readonly result?: CdpEvaluateResult;
    }

    interface CdpEvaluateResult {
      readonly result: CdpRemoteObject;
    }

    interface CdpTarget {
      readonly type: string;
      readonly url: string;
      readonly webSocketDebuggerUrl: string;
    }

    const transport = inject('obsidianTransport');
    if (transport?.type !== 'obsidian-cdp' || transport.port === undefined) {
      throw new Error('The desktop project must run on the CDP transport');
    }

    await setAsyncLongStackTraces(true);
    try {
      // DevTools' own completion request. REPL mode wraps the expression in an async function, so it runs every promise hook,
      // and `throwOnSideEffect` aborts the evaluation with an `EvalError` the moment one of them writes anything.
      const result = await sendCdpCommand(transport.port, 'Runtime.evaluate', {
        expression: 'app',
        generatePreview: false,
        includeCommandLineAPI: true,
        objectGroup: 'completion',
        replMode: true,
        returnByValue: false,
        silent: true,
        throwOnSideEffect: true,
        timeout: 500
      });
      expect(result.result?.result.subtype, result.result?.result.description).not.toBe('error');
    } finally {
      await setAsyncLongStackTraces(false);
    }

    async function sendCdpCommand(port: number, method: string, params: Record<string, unknown>): Promise<CdpResponse> {
      const targets = await readJson<CdpTarget[]>(`http://127.0.0.1:${String(port)}/json`);
      // A DevTools frontend, which the native DevTools test opens and which can outlive its close in this list, is a
      // `page` target too.
      const page = targets.find((target) => target.type === 'page' && !target.url.startsWith('devtools://'));
      if (!page) {
        throw new Error('No page target to evaluate in');
      }

      const webSocket = new WebSocket(page.webSocketDebuggerUrl);
      try {
        await new Promise((resolve, reject) => {
          webSocket.addEventListener('open', resolve, { once: true });
          webSocket.addEventListener('error', reject, { once: true });
        });
        return await new Promise<CdpResponse>((resolve) => {
          webSocket.addEventListener('message', ($event) => {
            const response = JSON.parse(String($event.data)) as CdpResponse;
            if (response.id === 1) {
              resolve(response);
            }
          });
          webSocket.send(JSON.stringify({ id: 1, method, params }));
        });
      } finally {
        webSocket.close();
      }
    }

    async function readJson<T>(url: string): Promise<T> {
      // This half runs in Node, outside Obsidian, so it uses `node:http` rather than Obsidian's `requestUrl`.
      return await new Promise<T>((resolve, reject) => {
        get(url, (incomingMessage) => {
          const chunks: Buffer[] = [];
          incomingMessage.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          incomingMessage.on('end', () => {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')) as T);
          });
          incomingMessage.on('error', reject);
        }).on('error', reject);
      });
    }
    async function setAsyncLongStackTraces(isEnabled: boolean): Promise<void> {
      await evalInObsidian({
        async callback({ app, shouldIncludeAsyncLongStackTraces }) {
          const pluginId = 'advanced-debug-mode';
          const plugin = app.plugins.getPlugin(pluginId);
          if (plugin) {
            await plugin.saveData({ shouldIncludeAsyncLongStackTraces });
          }
          await app.plugins.disablePlugin(pluginId);
          await app.plugins.enablePlugin(pluginId);
        },
        input: { shouldIncludeAsyncLongStackTraces: isEnabled }
      });
    }
  });

  it('should have Error.stackTraceLimit set from settings', async () => {
    const result = await evalInObsidian({
      callback() {
        return {
          stackTraceLimit: Error.stackTraceLimit
        };
      }
    });

    expect(typeof result.stackTraceLimit).toBe('number');
  });

  it('should be able to read debug mode state', async () => {
    const result = await evalInObsidian({
      callback({ app }) {
        return {
          debugModeValue: app.loadLocalStorage('DebugMode') ?? ''
        };
      }
    });

    expect(typeof result.debugModeValue).toBe('string');
  });

  it('should have settings accessible', async () => {
    const result = await evalInObsidian({
      callback({ app }) {
        const plugin = app.plugins.getPlugin('advanced-debug-mode');
        if (!plugin) {
          return { hasSettings: false };
        }

        return {
          hasSettings: true
        };
      }
    });

    expect(result.hasSettings).toBe(true);
  });

  it('should register commands', async () => {
    const result = await evalInObsidian({
      callback({ app }) {
        const commands = Object.keys(app.commands.commands).filter((id) => id.startsWith('advanced-debug-mode:'));
        return { commands };
      }
    });

    expect(result.commands).toContain('advanced-debug-mode:open-settings');
    expect(result.commands).toContain('advanced-debug-mode:toggle-dev-tools-button');
    expect(result.commands).toContain('advanced-debug-mode:abort-shared-operation');
    expect(result.commands).toContain('advanced-debug-mode:toggle-plugin-debug-messages');
  });
});
