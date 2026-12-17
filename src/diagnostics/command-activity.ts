import type { Command } from 'obsidian';

// What the memory trail and the freeze monitor say about the last command palette command: whether it still runs.
// Obsidian's `executeCommand` drops whatever the command's callback returns, so an async command looks finished the
// moment it starts. The tracker wraps the callback instead and waits for the promise it returns to settle.

interface CommandRun {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Set once, when the run settles.
  endedAt: null | number;
  readonly id: string;
  readonly startedAt: number;
}

const MILLISECONDS_IN_SECOND = 1000;

export class CommandActivityTracker {
  private lastRun: CommandRun | null = null;

  public constructor(private readonly now: () => number) {}

  /**
   * The last command that ran, and whether it still runs.
   *
   * @returns `command <id> running 42s`, `command <id> ended 300s ago (ran 80s)`, or `''` before the first command.
   */
  public getActivity(): string {
    const run = this.lastRun;
    if (!run) {
      return '';
    }

    const now = this.now();
    return run.endedAt === null ? `command ${run.id} running ${formatSeconds(now - run.startedAt)}` : `command ${run.id} ended ${formatSeconds(now - run.endedAt)} ago (ran ${formatSeconds(run.endedAt - run.startedAt)})`;
  }

  /**
   * Gives `executeCommand` a stand-in for the command whose callbacks report to this tracker. The stand-in inherits
   * everything else from the command, so the command object itself is left untouched.
   *
   * @param command - The command `executeCommand` was called with.
   * @returns The stand-in to pass on to Obsidian's `executeCommand`.
   */
  public wrapCommand(command: Command): Command {
    const wrapped = Object.create<Command>(command);
    const { callback, checkCallback, editorCallback, editorCheckCallback } = command;
    if (callback) {
      wrapped.callback = (): unknown => this.track(command.id, () => callback.call(command) as unknown);
    }

    // Obsidian reads a check callback's answer as "can run" when it is truthy and as "ran" when it is not `false`.
    if (checkCallback) {
      wrapped.checkCallback = (isChecking): boolean => isChecking ? Boolean(checkCallback.call(command, isChecking)) : this.track(command.id, () => checkCallback.call(command, isChecking)) !== false;
    }

    if (editorCallback) {
      wrapped.editorCallback = (editor, context): unknown => this.track(command.id, () => editorCallback.call(command, editor, context) as unknown);
    }

    if (editorCheckCallback) {
      wrapped.editorCheckCallback = (isChecking, editor, context): boolean =>
        isChecking
          ? Boolean(editorCheckCallback.call(command, isChecking, editor, context))
          : this.track(command.id, () => editorCheckCallback.call(command, isChecking, editor, context)) !== false;
    }

    return wrapped;
  }

  private track<T>(id: string, invoke: () => T): T {
    const run: CommandRun = { endedAt: null, id, startedAt: this.now() };
    this.lastRun = run;
    const end = (): void => {
      run.endedAt ??= this.now();
    };

    let result: T;
    try {
      result = invoke();
    } catch (error) {
      end();
      throw error;
    }

    if (isThenable(result)) {
      // Only observes the settle: the caller keeps the original promise and its rejection.
      result.then(end, end);
    } else {
      end();
    }

    return result;
  }
}

function formatSeconds(milliseconds: number): string {
  return `${String(Math.round(milliseconds / MILLISECONDS_IN_SECOND))}s`;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === 'object' && value !== null && typeof (value as Partial<PromiseLike<unknown>>).then === 'function';
}
