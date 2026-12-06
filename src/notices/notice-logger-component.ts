import type {
  Notice,
  PluginManifest
} from 'obsidian';

import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';
import { getDebugger } from '@mnaoumov/typescript-lib/debug';

import {
  formatNoticeSource,
  getNoticeSourceFromStack
} from './notice-source.ts';

/**
 * The `debug`-library namespace every notice is logged through. It sits under the plugin's own `advanced-debug-mode:*`,
 * so the `Plugin debug messages` view and the toggle command turn it on and off with the rest of the plugin's messages.
 */
export const NOTICES_DEBUG_NAMESPACE = 'advanced-debug-mode:notices';

/**
 * Enough frames for the logger's own, the `Notice` constructor's and the caller's, whatever limit is set.
 */
const NOTICE_SOURCE_STACK_TRACE_LIMIT = 50;

interface NoticeLoggerComponentConstructorParams {
  /**
   * Obsidian's `Notice.prototype`.
   *
   * Its `setAutoHide` (declared by `obsidian-typings`, not by `obsidian.d.ts`) is patched because Obsidian's `Notice`
   * constructor calls `this.setAutoHide(duration)` once, right after it creates `messageEl` with the text (read in
   * 1.15.1's `app.js`). So a patch on the prototype sees every notice, Obsidian's own as well as every plugin's, while a
   * replaced `Notice` constructor would only see the plugins that read `obsidian.Notice` after the patch.
   */
  readonly noticePrototype: Notice;

  /**
   * This plugin's id, whose frames at the top of the captured stack are the logger's own.
   */
  readonly pluginId: string;

  /**
   * Obsidian's `app.plugins`, whose `manifests` give a plugin its name. Its `manifests` is read when a notice is logged,
   * never kept, because Obsidian replaces that object when it reloads the manifests.
   */
  readonly plugins: PluginManifestsHolder;
}

interface NoticeLoggerComponentLogParams {
  readonly eventName: string;
  readonly isConstructorCall: boolean;
  readonly notice: Notice;
}

interface PluginManifestsHolder {
  readonly manifests: Readonly<Record<string, PluginManifest | undefined>>;
}

interface StackHolder {
  readonly stack: string;
}

/**
 * Logs every notice, with its source, its text and the time it was shown or changed, through
 * {@link NOTICES_DEBUG_NAMESPACE}.
 *
 * Ported from `Notice logger` (MIT), which logged each notice it found with a `MutationObserver` on the document body.
 * Patching the prototype instead logs synchronously, so the message sits next to the console messages around it, and
 * the call stack at the patch names the code that showed the notice.
 */
export class NoticeLoggerComponent extends MonkeyAroundComponent {
  private readonly loggedNotices = new WeakSet<Notice>();
  private readonly noticePrototype: Notice;
  private readonly pluginId: string;
  private readonly plugins: PluginManifestsHolder;

  public constructor(params: NoticeLoggerComponentConstructorParams) {
    super();
    this.plugins = params.plugins;
    this.noticePrototype = params.noticePrototype;
    this.pluginId = params.pluginId;
  }

  public override onload(): void {
    // A notice is logged when the constructor sets its auto-hide, not on later calls such as the one after a mouse leave.
    this.registerMethodPatch({
      $object: this.noticePrototype,
      methodName: 'setAutoHide',
      patchHandler: ({ fallback, originalThis }) => {
        const result = fallback();
        if (!this.loggedNotices.has(originalThis)) {
          this.loggedNotices.add(originalThis);
          this.log({ eventName: 'Notice shown', isConstructorCall: true, notice: originalThis });
        }
        return result;
      }
    });

    this.registerMethodPatch({
      $object: this.noticePrototype,
      methodName: 'setMessage',
      patchHandler: ({ fallback, originalThis }) => {
        const result = fallback();
        this.loggedNotices.add(originalThis);
        this.log({ eventName: 'Notice message changed', isConstructorCall: false, notice: originalThis });
        return result;
      }
    });
  }

  private getSource(isConstructorCall: boolean): string {
    const source = getNoticeSourceFromStack({
      ownPluginId: this.pluginId,
      shouldSkipConstructorFrame: isConstructorCall,
      stack: captureRawStack()
    });
    return formatNoticeSource(source, this.plugins.manifests);
  }

  private log(params: NoticeLoggerComponentLogParams): void {
    const noticeDebugger = getDebugger(NOTICES_DEBUG_NAMESPACE);
    if (!noticeDebugger.enabled) {
      return;
    }

    const source = this.getSource(params.isConstructorCall);
    // The text goes in as an argument, never into the format string, so a `%` in it is not read as a placeholder.
    noticeDebugger(
      '[%s] %s (%s): %s',
      formatNoticeTime(new Date()),
      params.eventName,
      source,
      params.notice.messageEl.textContent,
      params.notice
    );
  }
}

/**
 * Formats a time as local `yyyy-MM-dd HH:mm:ss.SSS`.
 *
 * @param date - The time to format.
 * @returns The formatted time.
 */
export function formatNoticeTime(date: Date): string {
  const DAY_DIGITS = 2;
  const MILLISECOND_DIGITS = 3;
  const datePart = `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const timePart = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), MILLISECOND_DIGITS)}`;
  return `${datePart} ${timePart}`;

  function pad(value: number, digits = DAY_DIGITS): string {
    return String(value).padStart(digits, '0');
  }
}

/**
 * Captures V8's own stack trace of the current call.
 *
 * `Error.captureStackTrace` on a plain object, not `new Error().stack`, because with long stack traces on, `Error` is
 * this plugin's patched class, whose `stack` drops this plugin's own frames and appends async ones. The limit is raised
 * for the capture only.
 *
 * @returns The stack trace.
 */
function captureRawStack(): string {
  const holder: StackHolder = { stack: '' };
  const originalStackTraceLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = Math.max(originalStackTraceLimit, NOTICE_SOURCE_STACK_TRACE_LIMIT);
  try {
    Error.captureStackTrace(holder);
  } finally {
    Error.stackTraceLimit = originalStackTraceLimit;
  }
  return holder.stack;
}
