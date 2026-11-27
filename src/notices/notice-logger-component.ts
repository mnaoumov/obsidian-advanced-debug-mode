import type { Notice } from 'obsidian';

import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';
import { getDebugger } from '@mnaoumov/typescript-lib/debug';

/**
 * The `debug`-library namespace every notice is logged through. It sits under the plugin's own `advanced-debug-mode:*`,
 * so the `Plugin debug messages` view and the toggle command turn it on and off with the rest of the plugin's messages.
 */
export const NOTICES_DEBUG_NAMESPACE = 'advanced-debug-mode:notices';

/**
 * The part of Obsidian's `Notice` prototype this component patches.
 *
 * `setAutoHide` is not in `obsidian.d.ts`. It is patched because Obsidian's `Notice` constructor calls
 * `this.setAutoHide(duration)` once, right after it creates `messageEl` with the text (read in 1.15.1's `app.js`). So
 * a patch on the prototype sees every notice, Obsidian's own as well as every plugin's, while a replaced `Notice`
 * constructor would only see the plugins that read `obsidian.Notice` after the patch.
 */
export interface NoticePrototype extends Notice {
  readonly setAutoHide: (duration: number) => this;
}

interface NoticeLoggerComponentConstructorParams {
  readonly noticePrototype: NoticePrototype;
}

/**
 * Logs every notice, with its text and the time it was shown or changed, through {@link NOTICES_DEBUG_NAMESPACE}.
 *
 * Ported from `Notice logger` (MIT), which logged each notice it found with a `MutationObserver` on the document body.
 * Patching the prototype instead logs synchronously, so the message sits next to the console messages around it and
 * its logger stack trace names the code that showed the notice.
 */
export class NoticeLoggerComponent extends MonkeyAroundComponent {
  private readonly loggedNotices = new WeakSet<Notice>();
  private readonly noticePrototype: NoticePrototype;

  public constructor(params: NoticeLoggerComponentConstructorParams) {
    super();
    this.noticePrototype = params.noticePrototype;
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
          this.log('Notice shown', originalThis);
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
        this.log('Notice message changed', originalThis);
        return result;
      }
    });
  }

  private log(eventName: string, notice: Notice): void {
    const noticeDebugger = getDebugger(NOTICES_DEBUG_NAMESPACE);
    if (!noticeDebugger.enabled) {
      return;
    }

    // The text goes in as an argument, never into the format string, so a `%` in it is not read as a placeholder.
    noticeDebugger('[%s] %s: %s', formatNoticeTime(new Date()), eventName, notice.messageEl.textContent, notice);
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
