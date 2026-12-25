import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { Platform } from 'obsidian';

/**
 * A stretch the hidden window was blocked for.
 */
export interface BlockedStretch {
  // At least this long: the time the next beat was overdue. The block itself is up to one interval longer.
  readonly duration: number;
  // On the clock of `performance.now()`.
  readonly startTime: number;
}

interface Heartbeat {
  readonly processorTimeInMilliseconds: number;
  readonly time: number;
}

interface HiddenWindowHeartbeatComponentConstructorParams {
  // The processor time this process has used, in milliseconds.
  readonly getProcessorTimeInMilliseconds: () => number;
  readonly onBlocked: (stretch: BlockedStretch) => void;
  readonly performanceNow: () => number;
  readonly targetDocument: Document;
}

const HEARTBEAT_INTERVAL_IN_MILLISECONDS = 50;
const MICROSECONDS_IN_MILLISECOND = 1000;
// A blocked window spends processor time. A system sleep, a throttled timer and a paused debugger spend next to none.
const MIN_PROCESSOR_SHARE = 0.05;

/**
 * Finds the freezes of a hidden window, which Chromium reports nothing for: a hidden window renders no frames, and since
 * Chromium 151 its long tasks come from the same monitor as the frames, which is gone while the window is hidden.
 *
 * A timer beats while the window is hidden, and only then. A beat that comes late says the window was blocked for at
 * least that long. The change of visibility is checked too, so a freeze that ends in a visible window is not lost.
 */
export class HiddenWindowHeartbeatComponent extends ComponentEx {
  private readonly getProcessorTimeInMilliseconds: () => number;
  private intervalId: null | number = null;
  private lastBeat: Heartbeat | null = null;
  private readonly onBlocked: (stretch: BlockedStretch) => void;
  private readonly performanceNow: () => number;
  private readonly targetDocument: Document;

  public constructor(params: HiddenWindowHeartbeatComponentConstructorParams) {
    super();
    this.getProcessorTimeInMilliseconds = params.getProcessorTimeInMilliseconds;
    this.onBlocked = params.onBlocked;
    this.performanceNow = params.performanceNow;
    this.targetDocument = params.targetDocument;
  }

  public override onload(): void {
    this.registerDomEvent(this.targetDocument, 'visibilitychange', () => {
      // The long stack traces wrap a listener, and once they are unloaded `removeEventListener` no longer finds the wrapper.
      if (this._loaded) {
        this.updateRunning();
      }
    });
    this.register(() => {
      this.stop();
    });
    this.updateRunning();
  }

  private beat(): void {
    const previous = this.lastBeat;
    const current: Heartbeat = { processorTimeInMilliseconds: this.getProcessorTimeInMilliseconds(), time: this.performanceNow() };
    this.lastBeat = current;
    if (!previous) {
      return;
    }

    const duration = current.time - previous.time - HEARTBEAT_INTERVAL_IN_MILLISECONDS;
    if (duration <= 0 || current.processorTimeInMilliseconds - previous.processorTimeInMilliseconds < duration * MIN_PROCESSOR_SHARE) {
      return;
    }

    this.onBlocked({ duration, startTime: current.time - duration });
  }

  private stop(): void {
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
    }
    this.intervalId = null;
    this.lastBeat = null;
  }

  private updateRunning(): void {
    const { hidden } = this.targetDocument;
    if (hidden === (this.intervalId !== null)) {
      return;
    }

    this.beat();
    if (!hidden) {
      this.stop();
      return;
    }

    this.intervalId = window.setInterval(() => {
      this.beat();
    }, HEARTBEAT_INTERVAL_IN_MILLISECONDS);
  }
}

/**
 * Gives the reading of the processor time this process has used, all its threads together.
 *
 * @returns The function that reads it, in milliseconds, or `null` off the desktop app, which has no Node.js.
 */
export function createProcessorTimeReader(): (() => number) | null {
  if (!Platform.isDesktop) {
    return null;
  }

  // Loaded here, behind the desktop guard, and with `require()`: esbuild leaves a dynamic `import()` of a `node:` URL native, and the renderer cannot resolve it.
  /* eslint-disable-next-line import-x/no-nodejs-modules, @typescript-eslint/no-require-imports, unicorn/prefer-module -- Guarded by Platform.isDesktop, which import-x cannot see and obsidianmd/no-nodejs-modules does. */
  const nodeProcess = require('node:process') as NodeJS.Process;
  return (): number => {
    const { system, user } = nodeProcess.cpuUsage();
    return (system + user) / MICROSECONDS_IN_MILLISECOND;
  };
}
