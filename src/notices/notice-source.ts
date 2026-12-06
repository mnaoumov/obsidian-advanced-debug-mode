import type { PluginManifest } from 'obsidian';

/**
 * A frame of a built-in function, which has no script location.
 */
export interface NativeStackFrame {
  readonly kind: 'native';
}

/**
 * Where a notice came from: Obsidian's own code, a plugin, or a call stack that does not say.
 */
export type NoticeSource = ObsidianNoticeSource | PluginNoticeSource | UnknownNoticeSource;

/**
 * A notice shown by Obsidian's own code.
 */
export interface ObsidianNoticeSource {
  readonly kind: 'obsidian';
}

/**
 * A frame in Obsidian's own scripts.
 */
export interface ObsidianStackFrame {
  readonly kind: 'obsidian';
}

/**
 * A frame in any other script, such as code typed into the console.
 */
export interface OtherStackFrame {
  readonly kind: 'other';
}

/**
 * A notice shown by a plugin.
 */
export interface PluginNoticeSource {
  readonly kind: 'plugin';
  readonly pluginId: string;
}

/**
 * A frame in a plugin's script.
 */
export interface PluginStackFrame {
  readonly kind: 'plugin';
  readonly pluginId: string;
}

/**
 * A separator line the long stack traces put between the frames of one async step and the next.
 */
export interface SeparatorStackFrame {
  readonly kind: 'separator';
}

/**
 * The kind of one stack frame, as far as the notice source is concerned.
 */
export type StackFrameKind = NativeStackFrame | ObsidianStackFrame | OtherStackFrame | PluginStackFrame | SeparatorStackFrame;

/**
 * A notice whose call stack names neither Obsidian nor a plugin.
 */
export interface UnknownNoticeSource {
  readonly kind: 'unknown';
}

interface GetNoticeSourceFromStackParams {
  /**
   * The id of this plugin. Its frames at the top of the stack are the logger's own and are skipped.
   */
  readonly ownPluginId: string;

  /**
   * Whether the logged call is the `setAutoHide` that Obsidian's `Notice` constructor makes, so the constructor's own
   * frame sits between the logger's frames and the code that created the notice.
   */
  readonly shouldSkipConstructorFrame: boolean;

  /**
   * The V8 stack trace captured inside the logger.
   */
  readonly stack: string;
}

/**
 * Both of Obsidian's plugin loaders name a plugin's script `plugin:<url-encoded id>` (its `//# sourceURL`), so V8 names
 * every frame of that script that way. Obsidian reads the id back with the same pattern (`/plugin:([^:]+)/`).
 */
const PLUGIN_FRAME_REGEXP = /plugin:(?<EncodedPluginId>[^:\s()]+):\d+:\d+\)?$/;

/**
 * Obsidian's own scripts: `app://obsidian.md/` on the desktop app, `http://localhost/` and `capacitor://localhost/` on
 * the mobile app.
 */
const OBSIDIAN_FRAME_REGEXP = /(?:\(|at )(?:async )?(?:app:\/\/obsidian\.md|https?:\/\/localhost|capacitor:\/\/localhost)\/[^\s()]+:\d+:\d+\)?$/;

/**
 * A frame with a script location: `...:<line>:<column>`, with or without the closing parenthesis.
 */
const LOCATION_REGEXP = /:\d+:\d+\)?$/;

const FRAME_PREFIX = 'at ';
const LONG_STACK_TRACE_SEPARATOR_PREFIX = 'at --- ';

/**
 * Classifies one line of a V8 stack trace.
 *
 * @param line - The line, such as `    at Notice.show (app://obsidian.md/app.js:1:2)`.
 * @returns The frame's kind, or `null` for a line that is not a frame, such as the error message.
 */
export function classifyStackFrame(line: string): null | StackFrameKind {
  const trimmedLine = line.trim();
  if (trimmedLine.startsWith(LONG_STACK_TRACE_SEPARATOR_PREFIX)) {
    return { kind: 'separator' };
  }

  if (!trimmedLine.startsWith(FRAME_PREFIX)) {
    return null;
  }

  const pluginMatch = PLUGIN_FRAME_REGEXP.exec(trimmedLine);
  const encodedPluginId = pluginMatch?.groups?.['EncodedPluginId'];
  if (encodedPluginId !== undefined) {
    return { kind: 'plugin', pluginId: decodePluginId(encodedPluginId) };
  }

  if (OBSIDIAN_FRAME_REGEXP.test(trimmedLine)) {
    return { kind: 'obsidian' };
  }

  // `at Reflect.construct (<anonymous>)`, `at new Promise (<anonymous>)`, `at Array.forEach (native)`: a built-in
  // function, which calls back whatever called it and so never decides the source.
  if (!LOCATION_REGEXP.test(trimmedLine)) {
    return { kind: 'native' };
  }

  return { kind: 'other' };
}

/**
 * Formats a notice source for the log line.
 *
 * @param source - The source.
 * @param pluginManifests - The manifests of the installed plugins, by id, which give a plugin its name.
 * @returns `Obsidian`, `<plugin name> (<plugin id>)`, or `unknown`.
 */
export function formatNoticeSource(source: NoticeSource, pluginManifests: Readonly<Record<string, PluginManifest | undefined>>): string {
  switch (source.kind) {
    case 'obsidian': {
      return 'Obsidian';
    }
    case 'plugin': {
      const pluginName = pluginManifests[source.pluginId]?.name;
      return pluginName === undefined ? source.pluginId : `${pluginName} (${source.pluginId})`;
    }
    default: {
      return 'unknown';
    }
  }
}

/**
 * Names the code that showed a notice, from the call stack captured inside the logger.
 *
 * The source is the DIRECT caller of Obsidian's `Notice` API: the first frame after the logger's own frames (and the
 * `Notice` constructor's frame, for a new notice), skipping built-in functions. A plugin frame names that plugin, a
 * frame in Obsidian's own scripts names Obsidian, and anything else - code typed into the console, an `eval`, a stack
 * that ends there, as when a plugin hands the constructor to a timer - is `unknown`, never a guess.
 *
 * The scan deliberately does not walk on past an Obsidian frame looking for a plugin further down. Monkey-patching
 * plugins put their wrapper frames around Obsidian's methods, this plugin's own `loadPlugin` patch among them, so a
 * plugin frame below an Obsidian one is as often a bystander as the cause.
 *
 * @param params - The stack and how to read it.
 * @returns The notice's source.
 */
export function getNoticeSourceFromStack(params: GetNoticeSourceFromStackParams): NoticeSource {
  const frames = params.stack
    .split('\n')
    .map((line) => classifyStackFrame(line))
    .filter((frame): frame is StackFrameKind => frame !== null && frame.kind !== 'native');

  let index = 0;
  while (index < frames.length && isOwnFrame(frames[index], params.ownPluginId)) {
    index++;
  }

  if (params.shouldSkipConstructorFrame && frames[index]?.kind === 'obsidian') {
    index++;
  }

  const callerFrame = frames[index];
  switch (callerFrame?.kind) {
    case 'obsidian': {
      return { kind: 'obsidian' };
    }
    case 'plugin': {
      return { kind: 'plugin', pluginId: callerFrame.pluginId };
    }
    default: {
      return { kind: 'unknown' };
    }
  }
}

function decodePluginId(encodedPluginId: string): string {
  try {
    return decodeURIComponent(encodedPluginId);
  } catch {
    return encodedPluginId;
  }
}

function isOwnFrame(frame: StackFrameKind | undefined, ownPluginId: string): boolean {
  return frame?.kind === 'plugin' && frame.pluginId === ownPluginId;
}
