import { Platform } from 'obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { BlockedStretch } from './hidden-window-heartbeat-component.ts';

import {
  createProcessorTimeReader,
  HiddenWindowHeartbeatComponent
} from './hidden-window-heartbeat-component.ts';

const HEARTBEAT_INTERVAL_IN_MILLISECONDS = 50;

interface Harness {
  // Moves the clock with no beat, as a block does; `processorShare` of it is spent on the processor.
  readonly block: (durationInMilliseconds: number, processorShare?: number) => void;
  readonly component: HiddenWindowHeartbeatComponent;
  readonly onBlocked: ReturnType<typeof vi.fn<(stretch: BlockedStretch) => void>>;
  readonly setHidden: (isHidden: boolean) => void;
  readonly targetDocument: Document;
  // Lets the timer fire once, on time.
  readonly tick: () => void;
}

function createHarness(isHidden: boolean): Harness {
  let time = 1000;
  let processorTimeInMilliseconds = 0;
  const targetDocument = document.implementation.createHTMLDocument();
  Object.defineProperty(targetDocument, 'hidden', { configurable: true, value: isHidden });
  const onBlocked = vi.fn<(stretch: BlockedStretch) => void>();
  const component = new HiddenWindowHeartbeatComponent({
    getProcessorTimeInMilliseconds: (): number => processorTimeInMilliseconds,
    onBlocked,
    performanceNow: (): number => time,
    targetDocument
  });

  return {
    block: (durationInMilliseconds, processorShare = 1): void => {
      time += durationInMilliseconds;
      processorTimeInMilliseconds += durationInMilliseconds * processorShare;
    },
    component,
    onBlocked,
    setHidden: (value): void => {
      Object.defineProperty(targetDocument, 'hidden', { configurable: true, value });
      targetDocument.dispatchEvent(new Event('visibilitychange'));
    },
    targetDocument,
    tick: (): void => {
      time += HEARTBEAT_INTERVAL_IN_MILLISECONDS;
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_IN_MILLISECONDS);
    }
  };
}

describe('HiddenWindowHeartbeatComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should report how late a beat came, and nothing for one on time', () => {
    const { block, component, onBlocked, tick } = createHarness(true);
    component.load();
    tick();
    expect(onBlocked).not.toHaveBeenCalled();

    block(400);
    tick();
    expect(onBlocked.mock.calls).toEqual([[{ duration: 400, startTime: 1100 }]]);

    tick();
    expect(onBlocked).toHaveBeenCalledOnce();
    component.unload();
  });

  it('should take a gap with next to no processor time for a system sleep', () => {
    const { block, component, onBlocked, tick } = createHarness(true);
    component.load();
    block(3_600_000, 0.001);
    tick();
    expect(onBlocked).not.toHaveBeenCalled();
    component.unload();
  });

  it('should beat only while the window is hidden', () => {
    const { block, component, onBlocked, setHidden, tick } = createHarness(false);
    component.load();
    expect(vi.getTimerCount()).toBe(0);

    // A block before the change was in a visible window, whose frame is reported.
    block(400);
    setHidden(true);
    expect(vi.getTimerCount()).toBe(1);
    tick();
    expect(onBlocked).not.toHaveBeenCalled();

    // The same state again starts no second timer.
    setHidden(true);
    expect(vi.getTimerCount()).toBe(1);

    setHidden(false);
    expect(vi.getTimerCount()).toBe(0);
    component.unload();
  });

  it('should report a block that ends as the window is shown', () => {
    const { block, component, onBlocked, setHidden } = createHarness(true);
    component.load();
    block(450);
    setHidden(false);
    expect(onBlocked.mock.calls).toEqual([[{ duration: 400, startTime: 1050 }]]);
    component.unload();
  });

  it('should stop on unload', () => {
    const { component } = createHarness(true);
    component.load();
    component.unload();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('should stay stopped when its listener outlives it', () => {
    const { component, setHidden, targetDocument } = createHarness(false);
    vi.spyOn(targetDocument, 'removeEventListener').mockReturnValue(undefined);
    component.load();
    component.unload();
    setHidden(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('createProcessorTimeReader', () => {
  const isSavedDesktop = Platform.isDesktop;

  afterEach(() => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: isSavedDesktop });
  });

  it('should read the time of this process on desktop', () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: true });
    expect(createProcessorTimeReader()?.()).toBeGreaterThan(0);
  });

  it('should give nothing off desktop', () => {
    Object.defineProperty(Platform, 'isDesktop', { configurable: true, value: false });
    expect(createProcessorTimeReader()).toBeNull();
  });
});
