// Parts S8a and S8b: what the simulation costs per frame of 1/60 s, which is two ticks, in the whole app on High, Medium and Low,
// at rest, while pouring and while a rip is dragged. It must be the only GPU work on the machine.

import { expect, test } from '@playwright/test';
import { TICK_RATE } from '../../src/contracts/quality';
import type { SimGpuMs } from '../../src/contracts/simulation';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { gpuLoad } from './harness';

const PARTS = { fabric: 0.45, fluid: 1.1, coupling: 0.3, maps: 0.25 } as const;
// Milliseconds of the whole simulation in one frame, on an RTX 5080.
const FRAME = { high: { median: 4.5, p95: 5.5 }, medium: { median: 2, p95: Infinity }, low: { median: 1, p95: Infinity } } as const;

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

for (const fluid of ['ink', 'jelly'] as const) for (const tier of ['high', 'medium', 'low'] as const) test(`the simulation of the default scene keeps its budgets on ${tier} with ${fluid}`, async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&tier=${tier}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  const load = gpuLoad();
  const measured = await page.evaluate(async ({ fluid, ticksPerFrame }) => {
    const app = window.__fluidFabric!;
    await app.ready;
    app.patchSettings({ 'pour.fluid': fluid });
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
      const totals = times.map((t) => t.fabric + t.fluid + t.coupling + t.maps).sort((a, b) => a - b);
      const quantile = (share: number) => +(ticksPerFrame * (totals[Math.floor((totals.length - 1) * share)] ?? 0)).toFixed(3);
      return {
        samples: times.length, fabric: median('fabric'), fluid: median('fluid'), coupling: median('coupling'),
        maps: median('maps'), output: median('output'), median: quantile(0.5), p95: quantile(0.95),
      };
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
  }, { fluid, ticksPerFrame: TICK_RATE / 60 });
  console.log(`S8 perf ${tier} ${fluid}, GPU load before: ${load} %. ${JSON.stringify(measured)}`);

  expect(errors).toEqual([]);
  for (const [name, part] of Object.entries(measured)) {
    expect(part.samples, `timed frames, ${name}`).toBeGreaterThan(60);
    expect(part.median, `median ms of a frame, ${name}`).toBeLessThanOrEqual(FRAME[tier].median);
    expect(part.p95, `p95 ms of a frame, ${name}`).toBeLessThanOrEqual(FRAME[tier].p95);
    for (const [kind, most] of tier === 'high' ? Object.entries(PARTS) : []) {
      expect(part[kind as keyof typeof PARTS], `ms of ${kind} per tick, ${name}`).toBeLessThanOrEqual(most);
    }
  }
});
