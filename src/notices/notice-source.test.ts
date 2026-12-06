import type { PluginManifest } from 'obsidian';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it
} from 'vitest';

import {
  classifyStackFrame,
  formatNoticeSource,
  getNoticeSourceFromStack
} from './notice-source.ts';

const OWN_PLUGIN_ID = 'advanced-debug-mode';

// The top of every stack the logger captures: its own frames, bundled into this plugin's `main.js`.
const OWN_FRAMES = [
  'Error',
  '    at captureRawStack (plugin:advanced-debug-mode:120:5)',
  '    at NoticeLoggerComponent.log (plugin:advanced-debug-mode:100:20)',
  '    at Notice.wrapper [as setAutoHide] (plugin:advanced-debug-mode:30:15)'
];

const CONSTRUCTOR_FRAME = '    at new Notice (app://obsidian.md/app.js:61234:12)';

function stackOf(...frames: string[]): string {
  return [...OWN_FRAMES, ...frames].join('\n');
}

describe('classifyStackFrame', () => {
  it('should read a plugin frame and decode its id', () => {
    expect(classifyStackFrame('    at Plugin.onload (plugin:my%20plugin:12:3)')).toEqual({ kind: 'plugin', pluginId: 'my plugin' });
    expect(classifyStackFrame('    at plugin:templater-obsidian:1:2')).toEqual({ kind: 'plugin', pluginId: 'templater-obsidian' });
  });

  it('should keep a plugin id that is not valid percent-encoding as it is', () => {
    expect(classifyStackFrame('    at plugin:broken%E0%A4:1:2')).toEqual({ kind: 'plugin', pluginId: 'broken%E0%A4' });
  });

  it('should read the desktop and mobile Obsidian scripts as Obsidian', () => {
    expect(classifyStackFrame(CONSTRUCTOR_FRAME)).toEqual({ kind: 'obsidian' });
    expect(classifyStackFrame('    at async t.loadPlugin (app://obsidian.md/app.js:1:2)')).toEqual({ kind: 'obsidian' });
    expect(classifyStackFrame('    at e.show (http://localhost/app.js:1:2)')).toEqual({ kind: 'obsidian' });
    expect(classifyStackFrame('    at capacitor://localhost/app.js:1:2')).toEqual({ kind: 'obsidian' });
  });

  it('should read a built-in function as native, and console or eval code as other', () => {
    expect(classifyStackFrame('    at Reflect.construct (<anonymous>)')).toEqual({ kind: 'native' });
    expect(classifyStackFrame('    at Array.forEach (native)')).toEqual({ kind: 'native' });
    expect(classifyStackFrame('    at <anonymous>:1:1')).toEqual({ kind: 'other' });
    expect(classifyStackFrame('    at eval (eval at run (plugin:x:1:2), <anonymous>:3:4)')).toEqual({ kind: 'other' });
  });

  it('should read a long stack trace separator, and ignore a line that is no frame', () => {
    expect(classifyStackFrame('    at --- setTimeout --- (0)')).toEqual({ kind: 'separator' });
    expect(classifyStackFrame('Error: boom')).toBeNull();
  });
});

describe('getNoticeSourceFromStack', () => {
  it('should name Obsidian for a notice Obsidian\'s own code created', () => {
    const stack = stackOf(CONSTRUCTOR_FRAME, '    at t.onFileOpen (app://obsidian.md/app.js:9:9)', '    at plugin:other-plugin:1:1');
    expect(getNoticeSourceFromStack({ ownPluginId: OWN_PLUGIN_ID, shouldSkipConstructorFrame: true, stack })).toEqual({ kind: 'obsidian' });
  });

  it('should name the plugin whose code created the notice', () => {
    const stack = stackOf(CONSTRUCTOR_FRAME, '    at Reflect.construct (<anonymous>)', '    at MyPlugin.run (plugin:templater-obsidian:5:6)');
    expect(getNoticeSourceFromStack({ ownPluginId: OWN_PLUGIN_ID, shouldSkipConstructorFrame: true, stack })).toEqual({
      kind: 'plugin',
      pluginId: 'templater-obsidian'
    });
  });

  it('should name this plugin for its own notice, below the logger frames and the constructor', () => {
    const stack = stackOf(CONSTRUCTOR_FRAME, '    at abortSharedOperation (plugin:advanced-debug-mode:7:8)');
    expect(getNoticeSourceFromStack({ ownPluginId: OWN_PLUGIN_ID, shouldSkipConstructorFrame: true, stack })).toEqual({
      kind: 'plugin',
      pluginId: OWN_PLUGIN_ID
    });
  });

  it('should name the direct caller of setMessage, with no constructor frame to skip', () => {
    const stack = stackOf('    at Progress.update (plugin:some-plugin:5:6)');
    expect(getNoticeSourceFromStack({ ownPluginId: OWN_PLUGIN_ID, shouldSkipConstructorFrame: false, stack })).toEqual({
      kind: 'plugin',
      pluginId: 'some-plugin'
    });
  });

  it('should report unknown for an async callback whose stack lost the plugin frame', () => {
    // A plugin passed the constructor to a timer, so nothing below it names who scheduled it.
    const stack = stackOf(CONSTRUCTOR_FRAME, '    at Reflect.construct (<anonymous>)');
    expect(getNoticeSourceFromStack({ ownPluginId: OWN_PLUGIN_ID, shouldSkipConstructorFrame: true, stack })).toEqual({ kind: 'unknown' });
  });

  it('should report unknown for code typed into the console', () => {
    const stack = stackOf(CONSTRUCTOR_FRAME, '    at <anonymous>:1:1');
    expect(getNoticeSourceFromStack({ ownPluginId: OWN_PLUGIN_ID, shouldSkipConstructorFrame: true, stack })).toEqual({ kind: 'unknown' });
  });

  it('should report unknown at a long stack trace separator, never reading on into the async parent', () => {
    const stack = stackOf(CONSTRUCTOR_FRAME, '    at --- setTimeout --- (0)', '    at plugin:some-plugin:1:1');
    expect(getNoticeSourceFromStack({ ownPluginId: OWN_PLUGIN_ID, shouldSkipConstructorFrame: true, stack })).toEqual({ kind: 'unknown' });
  });

  it('should not walk past an Obsidian caller to a plugin wrapper below it', () => {
    // This plugin's own `loadPlugin` patch sits under Obsidian's "Failed to load plugin" notice.
    const stack = stackOf(CONSTRUCTOR_FRAME, '    at async t.loadPlugin (app://obsidian.md/app.js:1:2)', '    at async plugin:advanced-debug-mode:3:4');
    expect(getNoticeSourceFromStack({ ownPluginId: OWN_PLUGIN_ID, shouldSkipConstructorFrame: true, stack })).toEqual({ kind: 'obsidian' });
  });
});

describe('formatNoticeSource', () => {
  it('should format each kind', () => {
    const pluginManifests = { 'templater-obsidian': castTo<PluginManifest>({ id: 'templater-obsidian', name: 'Templater' }) };
    expect(formatNoticeSource({ kind: 'obsidian' }, pluginManifests)).toBe('Obsidian');
    expect(formatNoticeSource({ kind: 'plugin', pluginId: 'templater-obsidian' }, pluginManifests)).toBe('Templater (templater-obsidian)');
    expect(formatNoticeSource({ kind: 'plugin', pluginId: 'gone' }, pluginManifests)).toBe('gone');
    expect(formatNoticeSource({ kind: 'unknown' }, pluginManifests)).toBe('unknown');
  });
});
