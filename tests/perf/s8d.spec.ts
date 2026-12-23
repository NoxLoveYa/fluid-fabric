// Part S8d: what one frame of 1/60 s costs with every particle of a tier alive and lying on the scene, at rest, while
// pouring and while a rip is dragged. It must be the only GPU work on the machine.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { TIER_SPECS } from '../../src/contracts/quality';
import type { SimGpuMs } from '../../src/contracts/simulation';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { gpuLoad } from './harness';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s8d/', import.meta.url));
// Milliseconds of the whole simulation in one frame, on an RTX 5080.
const FRAME = { high: { median: 4.5, p95: 5.5 }, medium: { median: 2, p95: Infinity }, low: { median: 1, p95: Infinity } } as const;

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

for (const tier of ['high', 'medium', 'low'] as const) test(`a full scene keeps the simulation budget on ${tier}`, async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&tier=${tier}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  const load = gpuLoad();
  const { maxParticles: capacity, particleSpacing: spacing } = TIER_SPECS[tier];
  const measured = await page.evaluate(async ({ capacity, spacing }) => {
    const app = window.__fluidFabric!;
    await app.ready;
    app.patchSettings({ 'post.grain': 0 });
    await app.advance(120);
    // The parts that no hook gives: how many slots are in use, and the buffers of the particles.
    const inside = app.simulation as unknown as {
      device: GPUDevice;
      fabric: { grid: { cells: [number, number]; rows: number; closedV: boolean } };
      fluid: { slots: number; buffers: { position: GPUBuffer; velocity: GPUBuffer; flags: GPUBuffer } };
    };
    const at = async (tool: 'pour' | 'grab', phase: 'down' | 'move' | 'up', x: number, y: number, frames: number) => {
      app.setTool(tool);
      app.pointer({ phase, x: x / 1280, y: y / 720 });
      await app.advance(frames);
    };
    // Every slot taken once, by pouring as much as the settings allow.
    app.patchSettings({ 'pour.radius': 0.05 });
    await at('pour', 'down', 690, 215, 1);
    for (let i = 0; i < 200 && inside.fluid.slots < capacity; i++) await app.advance(60);
    await at('pour', 'up', 690, 215, 1);
    app.patchSettings({ 'pour.radius': 0.02 });

    /** Puts every particle in layers on the parts of the cloth that face up, one spacing apart. */
    async function cover(): Promise<void> {
      const [position, normal] = [await app.simulation.readback('fabric.position'), await app.simulation.readback('fabric.normal')];
      const { cells: [around, along], rows, closedV } = inside.fabric.grid;
      const taken = new Set<string>();
      const spots: number[][] = [];
      for (let j = 0; j < (closedV ? along : rows - 1); j++) {
        for (let i = 0; i < around; i++) {
          const a = (j * around + i) * 4, b = (j * around + ((i + 1) % around)) * 4;
          const c = (((j + 1) % rows) * around + i) * 4;
          if (normal[a + 1]! < 0.35) continue;
          for (let u = 0.1; u < 1; u += 0.2) {
            for (let v = 0.1; v < 1; v += 0.2) {
              const p = [0, 1, 2].map((k) => position[a + k]! + u * (position[b + k]! - position[a + k]!) + v * (position[c + k]! - position[a + k]!));
              const key = p.map((x) => Math.floor(x / spacing)).join();
              if (taken.has(key)) continue;
              taken.add(key);
              spots.push([...p, normal[a]!, normal[a + 1]!, normal[a + 2]!]);
            }
          }
        }
      }
      const places = new Float32Array(capacity * 4);
      const still = new Float32Array(capacity * 4);
      const flags = new Uint32Array(capacity);
      for (let n = 0; n < capacity; n++) {
        const spot = spots[n % spots.length]!;
        const off = spacing * (0.5 + Math.floor(n / spots.length));
        places.set([spot[0]! + off * spot[3]!, spot[1]! + off * spot[4]!, spot[2]! + off * spot[5]!, 1], n * 4);
        still.set([0, 0, 0, 1], n * 4);
        flags[n] = 64 | 4; // alive, on the outer side, ink
      }
      const { queue } = inside.device;
      queue.writeBuffer(inside.fluid.buffers.position, 0, places);
      queue.writeBuffer(inside.fluid.buffers.velocity, 0, still);
      queue.writeBuffer(inside.fluid.buffers.flags, 0, flags);
    }

    const sample = async (frames: number, one: (frame: number) => Promise<unknown>) => {
      const times: SimGpuMs[] = [];
      const live: number[] = [];
      for (let i = 0; i < frames; i++) {
        await one(i);
        const { gpuMsPerTick: tick, ticksLastFrame: ticks, liveParticles } = app.simulation.stats;
        if (tick) {
          times.push({
            total: tick.total * ticks, fabric: tick.fabric * ticks, fluid: tick.fluid * ticks, coupling: tick.coupling * ticks,
            maps: tick.maps * ticks, output: tick.output * ticks,
          });
        }
        live.push(liveParticles);
      }
      const quantile = (part: keyof SimGpuMs, share: number) =>
        +(times.map((t) => t[part]).sort((a, b) => a - b)[Math.floor((times.length - 1) * share)] ?? 0).toFixed(3);
      // The passes alone: `total` also holds any time that another process takes between two of them.
      const sums = times.map((t) => t.fabric + t.fluid + t.coupling + t.maps + t.output).sort((a, b) => a - b);
      const passes = (share: number) => +(sums[Math.floor((sums.length - 1) * share)] ?? 0).toFixed(3);
      return {
        passesMedian: passes(0.5), passesP95: passes(0.95),
        samples: times.length, live: Math.min(...live.slice(10)), median: quantile('total', 0.5), p95: quantile('total', 0.95),
        fabric: quantile('fabric', 0.5), fluid: quantile('fluid', 0.5), coupling: quantile('coupling', 0.5),
        maps: quantile('maps', 0.5), output: quantile('output', 0.5),
      };
    };

    await cover();
    await app.advance(20);
    const rest = await sample(90, () => app.advance(1));
    const lying = await app.capture();
    await cover();
    await at('pour', 'down', 690, 215, 20);
    const pouring = await sample(90, () => app.advance(1));
    await at('pour', 'up', 690, 215, 1);
    await cover();
    await at('grab', 'down', 690, 262, 20);
    const drag = await sample(90, (i) => at('grab', 'move', 690 + (390 * Math.min(1, i / 60)), 262 - (172 * Math.min(1, i / 60)), 1));
    await at('grab', 'up', 1080, 90, 30);
    return { slots: inside.fluid.slots, rest, pouring, drag, lying };
  }, { capacity, spacing });
  const { lying, ...numbers } = measured;
  console.log(`S8d full scene on ${tier}, GPU load before: ${load} %. ${JSON.stringify(numbers)}`);
  await mkdir(SHOTS, { recursive: true });
  await writeFile(`${SHOTS}full-${tier}.png`, Buffer.from(lying.split(',')[1]!, 'base64'));

  expect(errors).toEqual([]);
  expect(numbers.slots, 'particle slots in use').toBe(capacity);
  for (const [name, part] of Object.entries({ rest: numbers.rest, pouring: numbers.pouring, drag: numbers.drag })) {
    expect(part.samples, `timed frames, ${name}`).toBeGreaterThan(60);
    expect(part.median, `median ms of a frame, ${name}`).toBeLessThanOrEqual(FRAME[tier].median);
    expect(part.p95, `p95 ms of a frame, ${name}`).toBeLessThanOrEqual(FRAME[tier].p95);
  }
});
