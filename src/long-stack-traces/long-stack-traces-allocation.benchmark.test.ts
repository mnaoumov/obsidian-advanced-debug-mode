import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { appendFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import process from 'node:process';
import { promiseHooks } from 'node:v8';
import { App } from 'obsidian';
import {
  describe,
  expect,
  it
} from 'vitest';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type { HeapUsage } from './heap-capture-guard.ts';

import { PluginSettings } from '../settings/plugin-settings.ts';
import { LongStackTracesDesktopComponent } from './desktop-long-stack-traces-component.ts';

interface SamplingHeapProfileNode {
  readonly children: SamplingHeapProfileNode[];
  readonly selfSize: number;
}

/**
 * The reactions per scenario. The default keeps the unit run short; the full benchmark is
 * `LONG_STACK_TRACES_BENCHMARK_REACTIONS=1000000 LONG_STACK_TRACES_BENCHMARK_REPORT=<file> npx vitest run --project unit-tests <this file>`,
 * which appends one line per scenario to the report file, because the unit setup swallows console output.
 *
 * Measured at one million reactions in Node.js 24, before and after captures became plain `Error.captureStackTrace` objects
 * with a bounded frame count, shared per call and skipped for the engine's own callbacks:
 * a `then` reaction added 4,893 bytes before and 1,663 after, a `Promise.all` element 9,390 before and 264 after.
 */
const REACTION_COUNT = Number(process.env['LONG_STACK_TRACES_BENCHMARK_REACTIONS'] ?? 50_000);
const BATCH_SIZE = 10_000;

function createComponent(settingsOverrides: Partial<PluginSettings>): LongStackTracesDesktopComponent {
  // A plain object, not a spied getter: a spy records every call, and the settings are read on every capture.
  const settings = Object.assign(new PluginSettings(), settingsOverrides);
  return new LongStackTracesDesktopComponent({
    app: new App(),
    nodeProcess: process,
    pluginId: 'test-plugin',
    pluginSettingsComponent: castTo<PluginSettingsComponent>({ settings }),
    promiseHooks,
    readHeapUsage: (): HeapUsage => ({ heapSizeLimitInBytes: 1, usedHeapSizeInBytes: 0 })
  });
}

async function measureAllocatedBytes(action: () => Promise<void>): Promise<number> {
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
      samplingInterval: 4096
    });
    await action();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    return sumSelfSize(profile.head);
  } finally {
    session.disconnect();
  }
}

function reaction(): void {
  // Nothing to do: the cost measured is the wrap around it.
}

async function runPromiseAll(): Promise<void> {
  const resolved = noopAsync();
  for (let done = 0; done < REACTION_COUNT; done += BATCH_SIZE) {
    await Promise.all(Array.from({ length: BATCH_SIZE }, () => resolved));
  }
}

async function runReactions(): Promise<void> {
  const resolved = noopAsync();
  for (let done = 0; done < REACTION_COUNT; done += BATCH_SIZE) {
    let last = resolved;
    for (let index = 0; index < BATCH_SIZE; index++) {
      last = resolved.then(reaction);
    }
    await last;
  }
}

function sumSelfSize(node: SamplingHeapProfileNode): number {
  let total = node.selfSize;
  for (const child of node.children) {
    total += sumSelfSize(child);
  }
  return total;
}

describe('long stack traces allocation benchmark', () => {
  // The budgets sit between the measured values above, with room for the sampling profiler's noise.
  it.each([
    ['then reactions', runReactions, 2500],
    ['Promise.all elements', runPromiseAll, 1000]
  ])('should allocate within budget per wrapped %s', async (label, run, budgetInBytes) => {
    const baselineBytes = await measureAllocatedBytes(run);

    const component = createComponent({ shouldIncludeAsyncLongStackTraces: false, shouldIncludeLongStackTraces: true });
    const savedError = window.Error;
    component.load();
    let patchedBytes: number;
    try {
      patchedBytes = await measureAllocatedBytes(run);
    } finally {
      component.unload();
      window.Error = savedError;
    }

    const bytesPerReaction = (patchedBytes - baselineBytes) / REACTION_COUNT;
    reportLine(
      `${label}: ${String(REACTION_COUNT)} reactions, unpatched ${formatMegabytes(baselineBytes)}, patched ${formatMegabytes(patchedBytes)}, ${bytesPerReaction.toFixed(0)} B per reaction added`
    );
    expect(bytesPerReaction).toBeLessThan(budgetInBytes);
  }, 600_000);
});

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function reportLine(line: string): void {
  const reportPath = process.env['LONG_STACK_TRACES_BENCHMARK_REPORT'];
  if (reportPath) {
    appendFileSync(reportPath, `${line}\n`);
  }
}
