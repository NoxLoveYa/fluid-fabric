// Part S2: what the fabric costs on the GPU at tier High. It must be the only GPU work on the machine.

import { expect, test } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { gpuLoad } from './harness';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

test('the fabric takes at most 0.45 ms per tick at High', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&tier=high`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);

  const load = gpuLoad();
  const measured = await page.evaluate(async () => {
    const hook = window.__fluidFabric!;
    const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
    /** Medians over 300 frames, per tick: each pass label, and the span from the first pass to the last. */
    const sample = async (between: (frame: number) => void) => {
      const times: { total: number; fabric: number; output: number }[] = [];
      for (let frame = 0; frame < 300; frame++) {
        between(frame);
        await hook.advance(1);
        const time = hook.simulation.stats.gpuMsPerTick;
        if (time) times.push(time);
      }
      return {
        samples: times.length,
        fabric: median(times.map((t) => t.fabric)),
        output: median(times.map((t) => t.output)),
        passes: median(times.map((t) => t.fabric + t.output)),
        span: median(times.map((t) => t.total)),
      };
    };
    await hook.advance(60);
    const rest = await sample(() => {});
    hook.setTool('grab');
    hook.pointer({ phase: 'down', x: 0.57, y: 0.32 });
    const dragged = await sample((frame) =>
      hook.pointer({ phase: 'move', x: 0.57 + 0.15 * Math.sin(frame / 20), y: 0.32 - 0.1 * Math.sin(frame / 33) }));
    hook.pointer({ phase: 'up', x: 0.57, y: 0.32 });
    return { adapter: hook.adapter, rest, dragged, errors: hook.errors };
  });
  console.log(`S2 perf, GPU load before: ${load} %. ${JSON.stringify(measured)}`);

  expect([...errors, ...measured.errors]).toEqual([]);
  expect(measured.adapter.isFallback).toBe(false);
  for (const { samples, fabric } of [measured.rest, measured.dragged]) {
    expect(samples).toBeGreaterThan(200);
    expect(fabric).toBeGreaterThan(0);
    expect(fabric, 'ms of fabric passes per tick').toBeLessThanOrEqual(0.45);
  }
});
