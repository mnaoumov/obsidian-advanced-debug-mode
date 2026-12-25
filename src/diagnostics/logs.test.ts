import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { join } from 'node:path';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type {
  LogFile,
  TrailFs
} from './logs.ts';

import {
  appendToTrail,
  getLogRetention,
  getLogsFolder,
  LogSubfolder,
  selectLogsToDelete
} from './logs.ts';

const DAY = 86_400_000;
const MEGABYTE = 1_048_576;
const COUNTED = ensureNonNullable(getLogRetention(LogSubfolder.Reports, 'freeze-report-2026-12-21T10-00-30.000Z.md'));
const COUNTED_BY_AGE_ONLY = ensureNonNullable(getLogRetention(LogSubfolder.Memory, 'heap-2026-12-21T10-00-30Z-critical.heapsnapshot'));
const ROTATED = ensureNonNullable(getLogRetention(LogSubfolder.Memory, 'memory-trail.jsonl'));
const NOW = Date.parse('2026-12-25T00:00:00.000Z');

function createLogFile(filePath: string, ageInDays: number, sizeInMegabytes: number, retention = COUNTED): LogFile {
  return { filePath, modifiedTimestamp: NOW - ageInDays * DAY, retention, sizeInBytes: sizeInMegabytes * MEGABYTE };
}

function select(files: readonly LogFile[]): string[] {
  return selectLogsToDelete(files, { maxAgeInDays: 14, maxSizeInMegabytes: 100, now: NOW }).map((file) => file.filePath);
}

describe('getLogsFolder', () => {
  it('should name the folder by the vault and its id, safe as a folder name', () => {
    function getFolder(vaultName: string): string {
      return getLogsFolder({ joinPath: join, systemTemporaryFolder: '/temp', vaultId: 'id', vaultName });
    }

    expect(getFolder('My vault')).toBe(join('/temp', 'obsidian-advanced-debug-mode', 'My vault-id'));
    expect(getFolder('a<b>c:d"e/f\\g|h?i*j')).toBe(join('/temp', 'obsidian-advanced-debug-mode', 'a_b_c_d_e_f_g_h_i_j-id'));
    expect(getFolder('')).toBe(join('/temp', 'obsidian-advanced-debug-mode', 'vault-id'));
  });
});

describe('getLogRetention', () => {
  it('should know the files the plugin writes by itself', () => {
    expect(getLogRetention(LogSubfolder.Freezes, 'freeze-trail.jsonl')).toBe('Rotated');
    expect(getLogRetention(LogSubfolder.Freezes, 'freeze-trail.jsonl.1')).toBe('Rotated');
    expect(getLogRetention(LogSubfolder.Freezes, 'freeze-profile-2026-12-14T16-00-00.000Z.cpuprofile')).toBe('AgeAndSize');
    expect(getLogRetention(LogSubfolder.Freezes, 'stall-2026-12-21T10-00-30.000Z.json')).toBe('AgeAndSize');
    expect(getLogRetention(LogSubfolder.Memory, 'memory-trail.jsonl')).toBe('Rotated');
    expect(getLogRetention(LogSubfolder.Memory, 'allocations-2026-12-21T10-00-30Z-warning.heapprofile')).toBe('AgeAndSize');
    expect(getLogRetention(LogSubfolder.Memory, 'heap-2026-12-21T10-00-30Z-critical.heapsnapshot')).toBe('AgeOnly');
    expect(getLogRetention(LogSubfolder.Reports, 'freeze-report-2026-12-21T10-00-30.000Z.md')).toBe('AgeAndSize');
    expect(getLogRetention(LogSubfolder.Startup, 'startup-history.jsonl')).toBe('Rotated');
  });

  it('should leave alone what the user asked for, and every other file', () => {
    expect(getLogRetention(LogSubfolder.CpuProfiles, 'cpu-profile-2026-12-21T10-00-30.000Z.cpuprofile')).toBeNull();
    expect(getLogRetention(LogSubfolder.Startup, 'startup-cpu-profile-2026-12-21T10-00-30.000Z.cpuprofile')).toBeNull();
    expect(getLogRetention(LogSubfolder.Memory, 'allocations-2026-12-21T10-00-30Z-manual.heapprofile')).toBeNull();
    expect(getLogRetention(LogSubfolder.Memory, 'heap-2026-12-21T10-00-30Z-manual.heapsnapshot')).toBeNull();
    expect(getLogRetention(LogSubfolder.Reports, 'freeze-report-mine.md')).toBeNull();
    expect(getLogRetention(LogSubfolder.Reports, 'freeze-trail.jsonl')).toBeNull();
  });
});

describe('selectLogsToDelete', () => {
  it('should pick the logs over the age limit, but never a trail', () => {
    expect(select([
      createLogFile('old', 15, 1),
      createLogFile('new', 13, 1),
      createLogFile('snapshot', 15, 1, COUNTED_BY_AGE_ONLY),
      createLogFile('trail', 15, 1, ROTATED)
    ])).toEqual(['old', 'snapshot']);
  });

  it('should pick the oldest until the rest fit, counting the trails and not the snapshots', () => {
    expect(select([
      createLogFile('newest', 1, 40),
      createLogFile('oldest', 3, 40),
      createLogFile('middle', 2, 40),
      createLogFile('trail', 4, 20, ROTATED),
      createLogFile('snapshot', 4, 4000, COUNTED_BY_AGE_ONLY)
    ])).toEqual(['oldest']);
  });

  it('should pick nothing within the limits', () => {
    expect(select([createLogFile('one', 1, 100)])).toEqual([]);
    expect(select([])).toEqual([]);
  });
});

describe('appendToTrail', () => {
  function append(size: null | number): TrailFs {
    const fs = castTo<TrailFs>({
      appendFileSync: vi.fn(),
      renameSync: vi.fn(),
      statSync: vi.fn(() => size === null ? undefined : { size })
    });
    appendToTrail({ filePath: '/trail.jsonl', fs, line: 'line\n', maxSizeInMegabytes: 1 });
    return fs;
  }

  it('should append, renaming a trail over its limit to its backup first', () => {
    for (const size of [null, MEGABYTE]) {
      const fs = append(size);
      expect(fs.renameSync).not.toHaveBeenCalled();
      expect(fs.appendFileSync).toHaveBeenCalledExactlyOnceWith('/trail.jsonl', 'line\n');
    }

    const fs = append(MEGABYTE + 1);
    expect(fs.renameSync).toHaveBeenCalledExactlyOnceWith('/trail.jsonl', '/trail.jsonl.1');
    expect(fs.appendFileSync).toHaveBeenCalledOnce();
  });
});
