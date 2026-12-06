import type { Notice } from 'obsidian';
import type { MockInstance } from 'vitest';

import { getDebugController } from '@mnaoumov/typescript-lib/debug';
import { noop } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import {
  formatNoticeTime,
  NoticeLoggerComponent,
  NOTICES_DEBUG_NAMESPACE
} from './notice-logger-component.ts';

const NOW = new Date(2026, 10, 27, 2, 5, 9, 7);
const FORMATTED_NOW = '2026-11-27 02:05:09.007';

interface FakeMessageEl {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- `setMessage` rewrites it, as the real `messageEl.setText` does.
  textContent: string;
}

// Shaped like Obsidian 1.15.1's `Notice`: the constructor writes the text into `messageEl`, then calls `setAutoHide`.
class FakeNotice {
  public readonly messageEl: FakeMessageEl;

  public constructor(message: string, duration = 4000) {
    this.messageEl = { textContent: message };
    this.setAutoHide(duration);
  }

  public setAutoHide(_duration: number): this {
    return this;
  }

  public setMessage(message: string): this {
    this.messageEl.textContent = message;
    return this;
  }
}

function createComponent(): NoticeLoggerComponent {
  const component = new NoticeLoggerComponent({
    getPluginName: (): null => null,
    noticePrototype: castTo<Notice>(FakeNotice.prototype),
    pluginId: 'advanced-debug-mode'
  });
  component.load();
  return component;
}

// The `debug` library prefixes the format string with the namespace and may add color and stack-trace arguments, so a
// call is matched by the arguments it must carry rather than by position.
function expectLogged(call: undefined | unknown[], eventName: string, text: string): void {
  expect(call?.[0]).toEqual(expect.stringContaining('[%s] %s (%s): %s'));
  // The fake is constructed from a test file, which no frame pattern names, so its source is unknown.
  expect(call).toEqual(expect.arrayContaining([FORMATTED_NOW, eventName, 'unknown', text]));
}

describe('formatNoticeTime', () => {
  it('should format a local time with milliseconds', () => {
    expect(formatNoticeTime(NOW)).toBe(FORMATTED_NOW);
  });
});

describe('NoticeLoggerComponent', () => {
  let originalNamespaces: string[] = [];
  let debugSpy: MockInstance<typeof console.debug>;

  beforeEach(() => {
    originalNamespaces = getDebugController().get();
    debugSpy = vi.spyOn(console, 'debug').mockImplementation(noop);
    vi.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    getDebugController().set(originalNamespaces);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should log a new notice and each message change, with the time, while the namespace is on', () => {
    getDebugController().set([NOTICES_DEBUG_NAMESPACE]);
    const component = createComponent();

    const notice = new FakeNotice('Saved 50% of the file');
    notice.setMessage('Saved the file');

    expect(debugSpy).toHaveBeenCalledTimes(2);
    expectLogged(debugSpy.mock.calls[0], 'Notice shown', 'Saved 50% of the file');
    expectLogged(debugSpy.mock.calls[1], 'Notice message changed', 'Saved the file');
    expect(debugSpy.mock.calls[0]).toContain(notice);
    component.unload();
  });

  it('should log a notice once, not again on a later auto-hide change', () => {
    getDebugController().set([NOTICES_DEBUG_NAMESPACE]);
    const component = createComponent();

    const notice = new FakeNotice('Hello');
    notice.setAutoHide(1000);

    expect(debugSpy).toHaveBeenCalledOnce();
    component.unload();
  });

  it('should log nothing while the namespace is off', () => {
    getDebugController().set([`-${NOTICES_DEBUG_NAMESPACE}`]);
    const component = createComponent();

    new FakeNotice('Hello').setMessage('World');

    expect(debugSpy).not.toHaveBeenCalled();
    component.unload();
  });

  it('should put the original methods back on unload', () => {
    const originalSetAutoHide = FakeNotice.prototype.setAutoHide;
    const originalSetMessage = FakeNotice.prototype.setMessage;
    const component = createComponent();

    expect(FakeNotice.prototype.setAutoHide).not.toBe(originalSetAutoHide);
    component.unload();

    expect(FakeNotice.prototype.setAutoHide).toBe(originalSetAutoHide);
    expect(FakeNotice.prototype.setMessage).toBe(originalSetMessage);
    expect(castTo<Notice>(new FakeNotice('x')).messageEl.textContent).toBe('x');
  });
});
