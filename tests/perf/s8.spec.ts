// Part S8a: what the simulation costs per tick in the whole app on High, at rest, wet and while a rip runs. It must be
// the only GPU work on the machine.

import { expect, test } from '@playwright/test';
import type { SimGpuMs } from '../../src/contracts/simulation';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { gpuLoad } from './harness';

const BUDGET = { fabric: 0.45, fluid: 1.1, coupling: 0.3, maps: 0.25 } as const;

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

test('the simulation of the default scene keeps its budgets', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&tier=high`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  const load = gpuLoad();
  const measured = await page.evaluate(async () => {
    const app = window.__fluidFabric!;
    await app.ready;
    await app.advance(120);
    const at = async (tool: 'pour' | 'grab', phase: 'down' | 'move' | 'up', x: number, y: number, frames: number) => {
      app.setTool(tool);
      app.pointer({ phase, x: x / 1280, y: y / 720 });
      await app.advance(frames);
    };
    const sample = async (frames: number, one: (frame: number) => Promise<unknown>) => {
      const times: SimGpuMs[] = [];
      for (let i = 0; i < frames; i++) {
        await one(i);
        const time = app.simulation.stats.gpuMsPerTick;
        if (time) times.push(time);
      }
      const median = (part: keyof SimGpuMs) => +times.map((t) => t[part]).sort((a, b) => a - b)[times.length >> 1]!.toFixed(3);
      return { samples: times.length, fabric: median('fabric'), fluid: median('fluid'), coupling: median('coupling'), maps: median('maps') };
    };
    const rest = await sample(90, () => app.advance(1));
    await at('pour', 'down', 690, 215, 150);
    const pouring = await sample(120, () => app.advance(1));
    await at('pour', 'up', 690, 215, 30);
    await at('grab', 'down', 690, 262, 10);
    const rip = await sample(120, (i) => at('grab', 'move', 690 + (390 * Math.min(1, i / 90)), 262 - (172 * Math.min(1, i / 90)), 1));
    await at('grab', 'up', 1080, 90, 30);
    const torn = await sample(90, () => app.advance(1));
    return { rest, pouring, rip, torn };
  });
  console.log(`S8 perf high, GPU load before: ${load} %. ${JSON.stringify(measured)}`);

  expect(errors).toEqual([]);
  for (const [name, part] of Object.entries(measured)) {
    expect(part.samples, `timed frames, ${name}`).toBeGreaterThan(60);
    for (const [kind, most] of Object.entries(BUDGET)) {
      expect(part[kind as keyof typeof BUDGET], `ms of ${kind} per tick, ${name}`).toBeLessThanOrEqual(most);
    }
  }
});
