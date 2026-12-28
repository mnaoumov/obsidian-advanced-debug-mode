// The stall watchdog's code for Electron's MAIN process.
//
// A stall is the renderer's main thread busy for good: nothing it runs can report it, because nothing it runs gets to
// run. So the watchdog lives in the main process, which `@electron/remote` reaches from the renderer: the renderer
// evaluates this source there with `remote.require('node:vm').runInThisContext`, and calls the function it returns once.
// Measured on 2026-12-21 in a harness-owned desktop Obsidian: a main-process timer kept firing through an 8 s busy-wait
// of the renderer, and `Debugger.pause` paused it within 2 ms and named the busy function.
//
// It is a string, not a function's `toString()`, because the bundler may rewrite a function's body (helpers it injects
// do not exist in the main process). It is plain ES2022 and uses nothing but what it is given and `process`.
//
// The watchdog:
// - takes the renderer's heartbeat, an `ipc-message` on `heartbeatChannel`, sent every second with a heap sample;
// - when none came for `thresholdInMilliseconds`, sends `Debugger.pause` over `webContents.debugger`, which V8 serves by
//   interrupt while JavaScript runs, records the call frames from `Debugger.paused`, and sends `Debugger.resume`;
// - writes `stall-<time>.json` to the freezes subfolder of the logs folder and a line to the memory trail, and does so again every
//   threshold while the stall lasts, so a stack that never changes shows as such;
// - writes a `stall ended` line when the heartbeat comes back after a capture;
// - captures nothing while the logs are off (`shouldKeepLogs`), because a capture is nothing but its files;
// - keeps `health.json` in the logs folder, whether the logs are kept or not, for a watchdog outside Obsidian: rewritten every 5 s, and at once when
//   the renderer turns stuck, is captured or comes back. It is written here, so it keeps moving while the renderer is
//   blocked, and it is removed when the watchdog stops, so a file with an old `time` means the main process is gone too;
// - stops on `dispose()`, and by itself when the page navigates (a reload) or the renderer goes away.
//
// The renderer must install the watchdog, then attach the debugger and send `Debugger.enable`, all BEFORE a stall: `Debugger.enable` is served on
// the renderer's main thread, so sent during a stall it waits for the stall to end (measured), and `Debugger.pause`
// fails with `Debugger agent is not enabled`. The watchdog comes first so it hears the `Debugger.scriptParsed` events the
// enable sends, which name the frames' scripts.

/**
 * The function {@link STALL_WATCHDOG_SOURCE} evaluates to.
 */
export type InstallStallWatchdog = (options: StallWatchdogOptions) => StallWatchdogHandle;

/**
 * What the watchdog returns.
 */
export interface StallWatchdogHandle {
  readonly dispose: () => void;
}

/**
 * What the renderer passes to the watchdog. `webContents` is the renderer's own, as `remote.getCurrentWebContents()`
 * returns it; `@electron/remote` hands the main process the real object.
 */
export interface StallWatchdogOptions {
  readonly healthFileName: string;
  readonly heartbeatChannel: string;
  readonly logsFolder: string;
  readonly memorySubfolder: string;
  readonly memoryTrailFileName: string;
  // This plugin's id: its own frames (wrappers on most stacks) are named only when no other plugin's frame is there.
  readonly ownPluginId: string;
  // How long `Debugger.pause` may take before the capture is written without frames.
  readonly pauseTimeoutInMilliseconds: number;
  readonly shouldKeepLogs: boolean;
  readonly stallSubfolder: string;
  readonly thresholdInMilliseconds: number;
  readonly webContents: unknown;
}

/**
 * The source of the function `(options: StallWatchdogOptions) => StallWatchdogHandle`, for `vm.runInThisContext` in the
 * main process. `options` may also carry `fs`, `path`, `now` and `timers` for the tests; the main process uses
 * `process.getBuiltinModule`, `Date.now` and its global timers.
 */
export const STALL_WATCHDOG_SOURCE = String.raw`(function installStallWatchdog(options) {
  'use strict';
  const webContents = options.webContents;
  const rendererDebugger = webContents.debugger;
  const fs = options.fs || process.getBuiltinModule('node:fs');
  const path = options.path || process.getBuiltinModule('node:path');
  const now = options.now || Date.now;
  const timers = options.timers || { clearInterval, clearTimeout, setInterval, setTimeout };
  const threshold = options.thresholdInMilliseconds;
  const CHECK_INTERVAL_IN_MILLISECONDS = 1000;
  const HEALTH_INTERVAL_IN_MILLISECONDS = 5000;
  const MAX_FRAMES = 200;
  const PROTOCOL_PLUGIN_URL_REGEXP = /^app:\/\/obsidian\.md\/_plugin\/[^?]*\?(?:.*&)?id=([^&#]+)/;
  const EVAL_PLUGIN_URL_REGEXP = /^plugin:([^:\s]+)/;
  const OBSIDIAN_URL_PREFIX = 'app://obsidian.md/';

  let lastBeatAt = now();
  let stallStartedAt = 0;
  let lastCaptureAt = 0;
  let captureCount = 0;
  let pending = null;
  let isPausedByOther = false;
  let isDisposed = false;
  let isWriteFailureLogged = false;
  let heap = null;
  let stallFile = null;
  let lastHealthAt = 0;
  let isReportedStuck = false;
  const healthPath = path.join(options.logsFolder, options.healthFileName);
  // The protocol's call frames name their script by id; 'url' on a frame is deprecated and empty in Electron 43 (measured).
  // 'Debugger.enable' reports every script parsed so far, and each later one, as 'Debugger.scriptParsed'.
  const scriptUrls = new Map();

  function decode(value) {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  function getSource(url) {
    if (!url) {
      return { kind: 'unknown' };
    }
    const match = PROTOCOL_PLUGIN_URL_REGEXP.exec(url) || EVAL_PLUGIN_URL_REGEXP.exec(url);
    if (match) {
      return { kind: 'plugin', pluginId: decode(match[1]) };
    }
    if (url.startsWith(OBSIDIAN_URL_PREFIX)) {
      return { kind: 'obsidian' };
    }
    return { kind: 'other', url };
  }

  function getCulprit(frames) {
    const pluginFrame = frames.find((frame) => frame.source.kind === 'plugin' && frame.source.pluginId !== options.ownPluginId)
      || frames.find((frame) => frame.source.kind === 'plugin');
    if (pluginFrame) {
      return pluginFrame.source;
    }
    const knownFrame = frames.find((frame) => frame.source.kind !== 'unknown');
    return knownFrame ? knownFrame.source : { kind: 'unknown' };
  }

  function formatSource(source) {
    switch (source.kind) {
      case 'plugin':
        return 'plugin ' + source.pluginId;
      case 'obsidian':
        return 'Obsidian';
      case 'other':
        return source.url;
      default:
        return 'unknown';
    }
  }

  function formatFrame(frame) {
    const name = frame.functionName || '(anonymous)';
    return frame.url ? name + ' (' + frame.url + ':' + String(frame.lineNumber + 1) + ':' + String(frame.columnNumber + 1) + ')' : name;
  }

  function toFileTime(timestamp) {
    return new Date(timestamp).toISOString().replaceAll(':', '-');
  }

  function logWriteFailure(error) {
    if (!isWriteFailureLogged) {
      isWriteFailureLogged = true;
      console.error('[advanced-debug-mode] Could not write the stall capture', error);
    }
  }

  function write(subfolder, fileName, content, isAppend) {
    try {
      const folder = path.join(options.logsFolder, subfolder);
      fs.mkdirSync(folder, { recursive: true });
      const filePath = path.join(folder, fileName);
      if (isAppend) {
        fs.appendFileSync(filePath, content);
      } else {
        fs.writeFileSync(filePath, content);
      }
    } catch (error) {
      logWriteFailure(error);
    }
  }

  // Paused on a breakpoint, the renderer is silent but not stuck: restarting it would end a debugging session.
  function isStuck(time) {
    return !isPausedByOther && time - lastBeatAt >= threshold;
  }

  function writeHealth() {
    const time = now();
    lastHealthAt = time;
    isReportedStuck = isStuck(time);
    const health = {
      time: new Date(time).toISOString(),
      stuck: isReportedStuck,
      heartbeatAgeInMilliseconds: time - lastBeatAt,
      lastHeartbeat: new Date(lastBeatAt).toISOString(),
      stuckThresholdInMilliseconds: threshold,
      pausedInDebugger: isPausedByOther,
      stallFile,
      heap
    };
    try {
      fs.mkdirSync(options.logsFolder, { recursive: true });
      // Renamed into place, so a reader never sees half a file.
      fs.writeFileSync(healthPath + '.tmp', JSON.stringify(health, null, 2) + '\n');
      fs.renameSync(healthPath + '.tmp', healthPath);
    } catch (error) {
      logWriteFailure(error);
    }
  }

  function removeHealth() {
    try {
      fs.rmSync(healthPath, { force: true });
    } catch (error) {
      logWriteFailure(error);
    }
  }

  function appendTrailLine(record) {
    write(options.memorySubfolder, options.memoryTrailFileName, JSON.stringify(record) + '\n', true);
  }

  function finishCapture(callFrames, error) {
    if (!pending) {
      return;
    }
    const capture = pending;
    pending = null;
    timers.clearTimeout(capture.timeout);
    const capturedAt = now();
    lastCaptureAt = capturedAt;
    captureCount += 1;
    const frames = (callFrames || []).slice(0, MAX_FRAMES).map((callFrame) => {
      const location = callFrame.location || {};
      const frame = {
        columnNumber: location.columnNumber || 0,
        functionName: callFrame.functionName || '',
        lineNumber: location.lineNumber || 0,
        url: callFrame.url || scriptUrls.get(location.scriptId) || ''
      };
      return { ...frame, source: getSource(frame.url) };
    });
    const culprit = getCulprit(frames);
    const fileName = 'stall-' + toFileTime(capture.sentAt) + '.json';
    const record = {
      time: new Date(capturedAt).toISOString(),
      entryType: 'stall',
      captureIndex: captureCount,
      stalledForInMilliseconds: capture.sentAt - stallStartedAt,
      lastHeartbeat: new Date(stallStartedAt).toISOString(),
      culprit,
      error: error || null,
      frames
    };
    write(options.stallSubfolder, fileName, JSON.stringify(record, null, 2) + '\n', false);
    // Relative to the logs folder, where health.json is.
    stallFile = options.stallSubfolder + '/' + fileName;
    appendTrailLine({
      time: record.time,
      event: 'stall: renderer blocked ' + String(Math.round(record.stalledForInMilliseconds / 1000)) + ' s, capture ' + String(captureCount)
        + ', ' + (error ? 'no stack: ' + error : 'running ' + formatSource(culprit) + (frames[0] ? ' at ' + formatFrame(frames[0]) : '')),
      entryType: 'stall',
      culprit,
      stallFile
    });
    writeHealth();
  }

  function capture() {
    const sentAt = now();
    if (!stallStartedAt) {
      stallStartedAt = lastBeatAt;
    }
    pending = {
      sentAt,
      timeout: timers.setTimeout(() => {
        finishCapture(null, 'Debugger.pause was not served within ' + String(options.pauseTimeoutInMilliseconds) + ' ms');
      }, options.pauseTimeoutInMilliseconds)
    };
    if (!rendererDebugger.isAttached()) {
      finishCapture(null, 'the debugger is not attached');
      return;
    }
    rendererDebugger.sendCommand('Debugger.pause').catch((error) => {
      finishCapture(null, 'Debugger.pause failed: ' + String(error && error.message || error));
    });
  }

  function check() {
    const time = now();
    if (time - lastHealthAt >= HEALTH_INTERVAL_IN_MILLISECONDS || isStuck(time) !== isReportedStuck) {
      writeHealth();
    }
    if (pending || isPausedByOther || !options.shouldKeepLogs) {
      return;
    }
    if (time - lastBeatAt < threshold) {
      return;
    }
    if (lastCaptureAt && time - lastCaptureAt < threshold) {
      return;
    }
    capture();
  }

  function onIpcMessage(_event, channel, heapSample) {
    if (channel !== options.heartbeatChannel) {
      return;
    }
    const time = now();
    if (captureCount > 0) {
      appendTrailLine({
        time: new Date(time).toISOString(),
        event: 'stall ended: renderer blocked ' + String(Math.round((time - stallStartedAt) / 1000)) + ' s, ' + String(captureCount) + ' capture(s)',
        entryType: 'stall-ended',
        stalledForInMilliseconds: time - stallStartedAt
      });
    }
    lastBeatAt = time;
    stallStartedAt = 0;
    lastCaptureAt = 0;
    captureCount = 0;
    heap = heapSample || null;
    stallFile = null;
    if (isReportedStuck) {
      writeHealth();
    }
  }

  function onDebuggerMessage(_event, method, params) {
    if (method === 'Debugger.scriptParsed') {
      if (params && params.url) {
        scriptUrls.set(params.scriptId, params.url);
      }
    } else if (method === 'Debugger.paused') {
      if (pending) {
        finishCapture(params && params.callFrames, null);
        rendererDebugger.sendCommand('Debugger.resume').catch(() => {
          // Resumed by someone else, or detached: nothing is left paused by this watchdog.
        });
      } else {
        // Paused by someone else: a breakpoint in DevTools. Not a stall, and not this watchdog's to resume.
        isPausedByOther = true;
      }
    } else if (method === 'Debugger.resumed') {
      if (isPausedByOther) {
        isPausedByOther = false;
        lastBeatAt = now();
      }
    }
  }

  function onNavigation(eventOrDetails, _url, isInPlace, isMainFrame) {
    const details = eventOrDetails || {};
    const mainFrame = typeof isMainFrame === 'boolean' ? isMainFrame : details.isMainFrame;
    const sameDocument = typeof isInPlace === 'boolean' ? isInPlace : details.isSameDocument;
    if (mainFrame && !sameDocument) {
      // A reload: the plugin that installed this is gone. Its Debugger domain would stay enabled on the session.
      dispose();
      if (rendererDebugger.isAttached()) {
        rendererDebugger.sendCommand('Debugger.disable').catch(() => {
          // Detached meanwhile.
        });
      }
    }
  }

  function dispose() {
    if (isDisposed) {
      return;
    }
    isDisposed = true;
    timers.clearInterval(interval);
    if (pending) {
      timers.clearTimeout(pending.timeout);
      pending = null;
    }
    webContents.removeListener('ipc-message', onIpcMessage);
    webContents.removeListener('did-start-navigation', onNavigation);
    webContents.removeListener('destroyed', dispose);
    webContents.removeListener('render-process-gone', dispose);
    rendererDebugger.removeListener('message', onDebuggerMessage);
    rendererDebugger.removeListener('detach', dispose);
    removeHealth();
  }

  webContents.on('ipc-message', onIpcMessage);
  webContents.on('did-start-navigation', onNavigation);
  webContents.once('destroyed', dispose);
  webContents.once('render-process-gone', dispose);
  rendererDebugger.on('message', onDebuggerMessage);
  rendererDebugger.once('detach', dispose);
  const interval = timers.setInterval(check, CHECK_INTERVAL_IN_MILLISECONDS);
  writeHealth();

  return { dispose };
})`;
