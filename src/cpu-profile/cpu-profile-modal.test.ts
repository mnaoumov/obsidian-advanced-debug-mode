import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it
} from 'vitest';

import type {
  CpuProfileComponent,
  CpuProfileRecording
} from './cpu-profile-component.ts';
import type { CpuProfile } from './cpu-profile.ts';

import { CpuProfileModal } from './cpu-profile-modal.ts';

const PLUGIN_URL = 'app://obsidian.md/_plugin/abc/known?id=known';
const OBSIDIAN_URL = 'app://obsidian.md/app.js';

// Root, then idle, then the plugin, Obsidian under the plugin, the garbage collector and a script of neither.
const PROFILE: CpuProfile = {
  endTime: 100_000,
  nodes: [
    { callFrame: { functionName: '(root)', url: '' }, children: [2, 3, 5, 6], id: 1 },
    { callFrame: { functionName: '(idle)', url: '' }, id: 2 },
    { callFrame: { functionName: 'onload', url: PLUGIN_URL }, children: [4], id: 3 },
    { callFrame: { functionName: 'getFiles', url: OBSIDIAN_URL }, id: 4 },
    { callFrame: { functionName: '(garbage collector)', url: '' }, id: 5 },
    { callFrame: { functionName: 'run', url: 'https://example.com/x.js' }, id: 6 }
  ],
  samples: [2, 3, 3, 4, 5, 6, 6, 6, 3, 2],
  startTime: 0,
  timeDeltas: [0, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000]
};

function openModal(recording: Partial<CpuProfileRecording>): CpuProfileModal {
  const modal = new CpuProfileModal({
    app: new App(),
    cpuProfileComponent: castTo<CpuProfileComponent>({ getPluginName: (pluginId: string) => pluginId === 'known' ? 'Known plugin' : pluginId }),
    recording: { filePath: '/tmp/cpu.cpuprofile', isStartup: false, profile: PROFILE, timestamp: 0, ...recording }
  });
  modal.onOpen();
  return modal;
}

describe('CpuProfileModal', () => {
  it('should list the CPU time per row, highest self time first', () => {
    const modal = openModal({});
    const text = modal.contentEl.textContent;

    expect(text).toContain('busy for 80 ms, idle for 20 ms.');
    expect(text).toContain('/tmp/cpu.cpuprofile');
    const rows = [...modal.contentEl.querySelectorAll(':scope tbody tr')].map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['Known plugin', '30 ms', '38%', '40 ms'],
      ['Other scripts', '30 ms', '38%', ''],
      ['Obsidian', '10 ms', '13%', ''],
      ['Garbage collection', '10 ms', '13%', '']
    ]);
    expect([...modal.contentEl.querySelectorAll(':scope td code')].map((codeEl) => codeEl.textContent)).toEqual(['Known plugin']);
  });

  it('should title a startup profile and say what it leaves out', () => {
    const modal = openModal({ isStartup: true });
    expect(modal.titleEl.textContent).toBe('Startup CPU profile');
    expect(modal.contentEl.textContent).toContain('Recorded from the load of this plugin to layout ready');

    const manual = openModal({});
    expect(manual.titleEl.textContent).toBe('CPU profile');
    expect(manual.contentEl.textContent).not.toContain('Recorded from the load of this plugin');
  });

  it('should say when the profile was not saved or has no busy samples', () => {
    const modal = openModal({ filePath: null, profile: { endTime: 10, nodes: [], startTime: 0 } });

    expect(modal.contentEl.textContent).toContain('The profile was not saved.');
    expect(modal.contentEl.textContent).toContain('No busy samples were recorded.');
    expect(modal.contentEl.querySelector('table')).toBeNull();
  });

  it('should show a share of 0% when the samples took no time', () => {
    const modal = openModal({
      profile: {
        endTime: 0,
        nodes: [{ callFrame: { functionName: 'onload', url: PLUGIN_URL }, id: 1 }],
        samples: [1],
        startTime: 0,
        timeDeltas: [0]
      }
    });

    const cells = [...modal.contentEl.querySelectorAll(':scope tbody td')].map((cell) => cell.textContent);
    expect(cells).toEqual(['Known plugin', '0 ms', '0%', '0 ms']);
  });

  it('should name the V8 internals row', () => {
    const modal = openModal({
      profile: {
        endTime: 1000,
        nodes: [{ callFrame: { functionName: '(program)', url: '' }, id: 1 }],
        samples: [1],
        startTime: 0,
        timeDeltas: [0]
      }
    });

    expect(modal.contentEl.querySelector(':scope tbody td')?.textContent).toBe('Browser and V8 internals');
  });
});
