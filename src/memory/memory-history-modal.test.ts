import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it
} from 'vitest';

import type { DesktopMemoryMonitorComponent } from './desktop-memory-monitor-component.ts';
import type {
  MemorySample,
  VaultEventCounts
} from './memory-monitor.ts';

import { MemoryHistoryModal } from './memory-history-modal.ts';
import {
  BYTES_IN_MEGABYTE,
  createEmptyVaultEventCounts
} from './memory-monitor.ts';

const GIGABYTE = 1024 * BYTES_IN_MEGABYTE;
const MINUTE = 60_000;

function createSample(timestamp: number, usedHeapBytes: number, vaultEvents?: VaultEventCounts): MemorySample {
  return {
    activity: 'command app:reload ended 3s ago (ran 0s)',
    externalBytes: 0,
    heapLimitBytes: 4 * GIGABYTE,
    residentSetSizeBytes: 2 * GIGABYTE,
    timestamp,
    totalHeapBytes: usedHeapBytes,
    usedHeapBytes,
    vaultEvents: vaultEvents ?? createEmptyVaultEventCounts()
  };
}

function openModal(samples: MemorySample[], trailFilePath: null | string = '/tmp/memory-trail.jsonl'): MemoryHistoryModal {
  const modal = new MemoryHistoryModal({
    app: new App(),
    desktopComponent: castTo<DesktopMemoryMonitorComponent>({
      getHistory: () => samples,
      getTrailFilePath: () => trailFilePath
    })
  });
  modal.onOpen();
  return modal;
}

describe('MemoryHistoryModal', () => {
  it('should say there are no samples yet', () => {
    const modal = openModal([]);

    expect(modal.contentEl.textContent).toContain('/tmp/memory-trail.jsonl');
    expect(modal.contentEl.textContent).toContain('No samples yet.');
    expect(modal.contentEl.querySelector('table')).toBeNull();
  });

  it('should say that nothing survives a crash while the logs are off', () => {
    const modal = openModal([], null);

    expect(modal.contentEl.textContent).toContain('The logs are off, so nothing here survives a crash.');
    expect(modal.contentEl.querySelector('code')).toBeNull();
  });

  it('should list the samples newest first, with the growth rate', () => {
    const modal = openModal([
      createSample(0, GIGABYTE),
      createSample(MINUTE, 2 * GIGABYTE, { create: 0, delete: 250, metadataChanged: 0, modify: 0, rename: 40 })
    ]);

    expect(modal.contentEl.textContent).toContain('Heap growth over the history: 1.00 GB/min up.');
    const rows = [...modal.contentEl.querySelectorAll(':scope tbody tr')].map((row) => [...row.querySelectorAll('td')].slice(1).map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['2.00 GB', '50%', '2.00 GB', '2.00 GB', 'command app:reload ended 3s ago (ran 0s)', 'delete 250, rename 40'],
      ['1.00 GB', '25%', '1.00 GB', '2.00 GB', 'command app:reload ended 3s ago (ran 0s)', '']
    ]);
  });

  it('should say when the heap went down', () => {
    const modal = openModal([createSample(0, 2 * GIGABYTE), createSample(MINUTE, GIGABYTE)]);

    expect(modal.contentEl.textContent).toContain('1.00 GB/min down.');
  });

  it('should leave the growth rate out for a single sample', () => {
    const modal = openModal([createSample(0, GIGABYTE)]);

    expect(modal.contentEl.textContent).not.toContain('Heap growth');
  });
});
