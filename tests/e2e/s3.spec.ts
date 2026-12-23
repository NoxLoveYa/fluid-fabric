// Part S3: the fluid through the real interface, without contact with the fabric. Gates G5, G6 and G7, the sort, the
// budget, the fluid settings, the tools, fluids together, every built-in object, and the screenshots.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { FLUID_IDS } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { densityRatios, meanCompression } from '../helpers/meshMeasures';
import { variation } from '../perf/p2Measures';
import { startFluidServer } from './s3/server';
import { SLAB } from './s3/objects';
import { hanging } from './s3/threads';
import type { SimApi } from './s3/sim';
import type { AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s3/', import.meta.url));
const RESULTS = fileURLToPath(new URL('../../artifacts/s3/', import.meta.url));
const SPACING = 0.0125;
declare global {
  interface Window {
    s3?: SimApi;
  }
}

let server: AppServer;
let page: Page;
let errors: string[];

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => {
  server = await startFluidServer();
  page = await browser.newPage();
  errors = collectErrors(page);
  await mkdir(SHOTS, { recursive: true });
  await mkdir(RESULTS, { recursive: true });
});
test.afterAll(async () => {
  await page?.close();
  await server?.close();
});
/** Every test starts on a fresh page, with the default settings. */
test.beforeEach(async () => {
  await page.goto(server.url);
  await page.waitForFunction(() => window.s3 !== undefined);
});
test.afterEach(async () => {
  expect(await page.evaluate(() => window.s3!.errors)).toEqual([]);
  expect(errors).toEqual([]);
});

const record = async (name: string, result: unknown) => {
  console.log(name, JSON.stringify(result));
  await writeFile(`${RESULTS}${name}.json`, JSON.stringify(result, null, 2));
};

/** Alive particles by slot, with their springs. */
const slots = () => page.evaluate(async () => {
  const s = await window.s3!.slots();
  return {
    position: Array.from(s.position), velocity: Array.from(s.velocity), flags: Array.from(s.flags),
    springs: Array.from(s.springs),
  };
});
const alivePositions = (position: number[]) => new Float32Array(position.filter((_, i) => position[i - (i % 4) + 3]! > 0));
const compression = (points: Float32Array) => meanCompression(densityRatios(points, SPACING));

test('the sort is a permutation, and every particle is in the correct cell', async () => {
  const result = await page.evaluate(async () => {
    const s3 = window.s3!;
    await s3.load('knot');
    await s3.pour([0.35, 1.1, 0.3], 45);
    await s3.hold('pour', [[1.4, 0.4, 4], [1.4, 0.4, 4]], [0, 0, -1], 20);
    const s = await s3.sortOnly();
    const live = s.cells[s.cells.length - 1]!;
    let alive = 0;
    for (let i = 0; i < s.used; i++) alive += s.position[i * 4 + 3]! > 0 ? 1 : 0;
    const seen = new Uint8Array(s.used);
    let wrongSlot = 0, wrongPlace = 0, wrongCell = 0;
    const h = 2.2 * 0.0125;
    for (let i = 0; i < live; i++) {
      const slot = s.sortedSlot[i]!;
      if (seen[slot] || !(s.position[slot * 4 + 3]! > 0) || s.slotSorted[slot] !== i) wrongSlot++;
      seen[slot] = 1;
      const cell = [0, 1, 2].map((k) => {
        const x = s.predicted[i * 4 + k]!;
        if (Math.abs(x - (s.position[slot * 4 + k]! + s.velocity[slot * 4 + k]! * s.dt)) > 1e-5) wrongPlace++;
        return Math.floor(x / Math.fround(h));
      });
      const bucket = (cell[0]! & 63) + 64 * ((cell[1]! & 31) + 32 * (cell[2]! & 63));
      if (i < (bucket ? s.cells[bucket - 1]! : 0) || i >= s.cells[bucket]!) wrongCell++;
    }
    return { live, alive, wrongSlot, wrongPlace, wrongCell };
  });
  await record('sort', result);
  expect(result.live).toBeGreaterThan(1000);
  expect(result).toMatchObject({ alive: result.live, wrongSlot: 0, wrongPlace: 0, wrongCell: 0 });
});

test('live particles stay within the budget, and none are left below the scene', async () => {
  const result = await page.evaluate(async () => {
    const s3 = window.s3!;
    await s3.load('knot');
    const beside = [[1.4, 0.4, 4], [1.4, 0.4, 4]] as const;
    const seen: { budget: number; live: number; count: number }[] = [];
    for (const budget of [1500, 600, 900]) {
      s3.setBudget(budget);
      // Onto the knot, where the fluid stays, so that the ring really fills.
      await s3.pour([0.35, 1.1, 0.3], 100);
      await s3.frames(4);
      seen.push({ budget, live: s3.stats().liveParticles, count: (await s3.particles()).count });
    }
    s3.reset('fluid');
    s3.setBudget(65536);
    await s3.hold('pour', beside, [0, 0, -1], 40);
    const falling = await s3.particles();
    let lowest = 0;
    for (let i = 0; i < falling.count; i++) lowest = Math.min(lowest, falling.position[i * 4 + 1]!);
    await s3.frames(150);
    return { seen, falling: falling.count, lowest, left: (await s3.particles()).count, live: s3.stats().liveParticles };
  });
  await record('budget', result);
  for (const { budget, live, count } of result.seen) {
    expect(count).toBeLessThanOrEqual(budget);
    expect(live).toBeLessThanOrEqual(budget);
    expect(live, 'the ring was filled').toBeGreaterThan(0.6 * budget);
  }
  expect(result.falling).toBeGreaterThan(100);
  expect(result.lowest).toBeGreaterThanOrEqual(-1.82);
  expect(result).toMatchObject({ left: 0, live: 0 });
});

/** How far the widths stray from the straight line through them, as a share of their mean. */
function ripple(widths: number[]): number {
  const middle = (widths.length - 1) / 2;
  const mean = widths.reduce((a, b) => a + b, 0) / widths.length;
  const slope = widths.reduce((a, w, i) => a + (i - middle) * (w - mean), 0)
    / widths.reduce((a, _, i) => a + (i - middle) ** 2, 0);
  return Math.sqrt(widths.reduce((a, w, i) => a + (w - mean - slope * (i - middle)) ** 2, 0) / widths.length) / mean;
}

for (const fluid of ['ink', 'glue', 'jelly'] as const) {
  test(`G5 a falling rope, ${fluid}`, async () => {
    const result = await page.evaluate(async ({ id, slab }) => {
      const s3 = window.s3!;
      await s3.load(slab);
      s3.set({ 'pour.fluid': id });
      const top = s3.surface(0, 0, 1)!;
      const look = [[0, top + 0.25, 1], [0, top + 0.22, 0], 40, [[-0.1, top + 0.45, 0], [0.1, top + 0.09, 0]]] as const;
      s3.remember(...look);
      const pointer = (phase: 'down' | 'move') => ({ tool: 'pour' as const, phase, origin: [0, top + 0.45, 4] as const, direction: [0, 0, -1] as const });
      s3.step(pointer('down'));
      for (let i = 0; i < 30; i++) s3.step(pointer('move'));
      await s3.settle();
      // Everything from the nozzle to near the slab; the window of the gate is cut out of it below. The fall ends on
      // top of the pile that the stream builds: the highest fluid that has slowed down, at any time of these frames. What
      // still falls is faster than the 1.2 units/s with which it left the nozzle.
      const frames: number[][] = [];
      let pile = 0;
      for (let frame = 0; frame < 60; frame++) {
        s3.step(pointer('move'));
        await s3.settle();
        frames.push(await s3.rowsCovered(...look));
        if (frame % 4 !== 0) continue;
        const { position, velocity, count } = await s3.particles();
        const landed: number[] = [];
        for (let i = 0; i < count; i++) {
          const y = position[i * 4 + 1]! - top;
          if (Math.hypot(velocity[i * 4]!, velocity[i * 4 + 1]!, velocity[i * 4 + 2]!) < 0.8 && y > 0 && y < 0.3) landed.push(y);
        }
        landed.sort((a, b) => a - b);
        pile = Math.max(pile, landed[Math.floor(0.99 * (landed.length - 1))] ?? 0);
      }
      return { nozzle: s3.nozzle()!, pile, frames };
    }, { id: fluid, slab: SLAB });
    // The middle 60% of the fall, from the nozzle down to the pile. Row 0 is at the nozzle, the last 0.09 above the slab.
    const rows = result.frames[0]!.length;
    const row = (height: number) => Math.min(rows, Math.round(((0.45 - height) / 0.36) * rows));
    const fall = 0.45 - result.pile;
    const cut = result.frames.map((frame) => frame.slice(row(result.pile + 0.8 * fall), row(result.pile + 0.2 * fall)));
    const widths = cut.map((w) => ({
      variation: variation(w), ripple: ripple(w), narrowest: Math.min(...w), mean: w.reduce((a, b) => a + b, 0) / w.length,
    }));
    const third = Math.floor(cut[0]!.length / 3);
    const sum = (rows: (w: number[]) => number[]) => cut.reduce((a, w) => a + rows(w).reduce((b, c) => b + c, 0), 0);
    const measured = {
      // A rope that thins as it speeds up varies by its taper alone; the ripple is what is left without it.
      worstRipple: Math.max(...widths.map((w) => w.ripple)),
      bottomOverTop: sum((w) => w.slice(-third)) / sum((w) => w.slice(0, third)),
      pile: result.pile,
      rows: cut[0]!.length,
      worstVariation: Math.max(...widths.map((w) => w.variation)),
      narrowestRowPixels: Math.min(...widths.map((w) => w.narrowest)),
      meanWidthPixels: widths.reduce((a, w) => a + w.mean, 0) / widths.length,
    };
    await record(`g5_${fluid}`, measured);
    expect(Math.abs(result.nozzle!.position[2]), 'pours onto the middle of the slab').toBeLessThan(0.2);
    expect(measured.rows).toBeGreaterThan(200);
    expect(measured.meanWidthPixels).toBeGreaterThan(8);
    expect(measured.meanWidthPixels).toBeLessThan(120);
    expect(measured.narrowestRowPixels, 'a gap in the rope').toBeGreaterThan(0);
    expect(measured.worstVariation).toBeLessThanOrEqual(0.15);
    expect(measured.worstRipple, 'lumps in the rope').toBeLessThanOrEqual(0.05);
    expect(measured.bottomOverTop, 'the rope thins as it falls').toBeLessThan(0.95);
  });
}

/** Height of a body of fluid above a level: from the 2nd to the 98th percentile. */
const heightOn = (points: Float32Array, level: number) => {
  const heights = [...points].filter((_, i) => i % 4 === 1).map((y) => y - level).sort((a, b) => a - b);
  return heights[Math.floor(0.98 * (heights.length - 1))]! - heights[Math.floor(0.02 * (heights.length - 1))]!;
};

/** A ball of fluid resting on the slab, and after the given number of frames. */
async function ball(fluid: 'jelly' | 'water', patch: Record<string, number>, frames: number) {
  const top = await page.evaluate(async ({ id, settings, slab }) => {
    const s3 = window.s3!;
    await s3.load(slab);
    s3.set({ 'pour.fluid': id, ...settings });
    const y = s3.surface(0, 0, 1)!;
    await s3.place([0, y + 0.09 + 0.5 * 0.0125, 0], (a, b, c) => Math.hypot(a, b, c) <= 0.09, Infinity);
    return y;
  }, { id: fluid, settings: patch, slab: SLAB });
  const start = alivePositions((await slots()).position);
  await page.evaluate((n) => window.s3!.frames(n), frames);
  const after = await slots();
  const points = alivePositions(after.position);
  return {
    top, particles: start.length / 4, left: points.length / 4, startHeight: heightOn(start, top),
    height: heightOn(points, top), points, springs: after.springs.filter((word, i) => i % 2 === 0 && word !== 0).length,
  };
}

test('G6 a jelly ball keeps its shape and a water ball spreads', async () => {
  const runs: Record<string, object & { kept: number }> = {};
  for (const fluid of ['jelly', 'water'] as const) {
    const { points, ...run } = await ball(fluid, {}, 120);
    runs[fluid] = { ...run, kept: run.height / run.startHeight };
    if (fluid === 'jelly') expect(run.springs, 'the jelly holds together by springs').toBeGreaterThan(run.particles);
  }
  await record('g6_ball', runs);
  expect(runs['jelly']!.kept).toBeGreaterThanOrEqual(0.7);
  expect(runs['water']!.kept).toBeLessThanOrEqual(0.15);
});

/** A drop of glue that hangs under the slab: a flat pool against it with a ball under its middle. */
async function drip(settings: Record<string, number>, samples: number) {
  const bottom = await page.evaluate(async ({ patch, slab }) => {
    const s3 = window.s3!;
    await s3.load(slab);
    s3.set({ 'pour.fluid': 'glue', ...patch });
    const y = s3.surface(0, 0, -1)!;
    const spacing = 0.0125;
    const under = -3.5 * spacing - 0.075 + 0.01;
    await s3.place([0, y, 0], (a, b, c) => (b <= -0.5 * spacing && b >= -3.5 * spacing && Math.hypot(a, c) <= 0.12)
      || Math.hypot(a, b - under, c) <= 0.075, Infinity);
    return y;
  }, { patch: settings, slab: SLAB });
  // How far the drawn shapes reach that are joined to the slab, to the centres of the lowest of them: a thread is held
  // by tethers and drawn as capsules, which springs and particles alone do not show.
  const reach: number[] = [];
  const lowest: number[] = [];
  await page.evaluate(() => window.s3!.frames(1));
  for (let sample = 0; sample < samples; sample++) {
    const drawn = await page.evaluate(async () => {
      const s = await window.s3!.drawn([]);
      return { particles: Array.from(s.particles), a: Array.from(s.a), b: Array.from(s.b) };
    });
    reach.push(hanging(drawn, bottom, 1.75, [], () => 0).length - 0.8 * SPACING);
    const { position } = await slots();
    const alive = position.filter((_, i) => i % 4 === 3).map((w) => (w > 0 ? 1 : 0));
    lowest.push(Math.min(bottom, ...alive.map((a, i) => (a ? position[i * 4 + 1]! : bottom))) - bottom);
    await page.evaluate(() => window.s3!.frames(4));
  }
  return { reach, lowest };
}

test('G6 a glue string reaches far before it breaks', async () => {
  const { reach, lowest } = await drip({}, 30);
  const longest = Math.max(...reach);
  // Broken: what hangs is far shorter than it was, while the drop has fallen on.
  const brokeAt = reach.findIndex((r, i) => i > reach.indexOf(longest) && r < 0.5 * longest);
  const result = { longest, brokeAfterSeconds: brokeAt < 0 ? null : (brokeAt * 4) / 60, reach, lowest };
  await record('g6_string', result);
  expect(reach[0]!, 'the drip starts short').toBeLessThan(0.2);
  expect(longest).toBeGreaterThanOrEqual(0.3);
  expect(brokeAt, 'the string breaks').toBeGreaterThan(0);
});

for (const fluid of FLUID_IDS) {
  test(`G7 stable for 60 s of pouring and dragging, ${fluid}`, async () => {
    test.setTimeout(600_000);
    await page.evaluate(async (id) => {
      await window.s3!.load('knot');
      window.s3!.set({ 'pour.fluid': id });
    }, fluid);
    const compressions: number[] = [];
    let notFinite = 0;
    for (let second = 0; second < 60; second++) {
      await page.evaluate(async (at) => {
        const s3 = window.s3!;
        // The stream sweeps over the knot, and every fifth second the fabric is dragged instead.
        const x = 0.8 * Math.sin(at * 0.7);
        await s3.hold('pour', [[x, 1.1, 4], [-x, 1.0, 4]], [0, 0, -1], at % 5 === 4 ? 20 : 56);
        if (at % 5 === 4) await s3.hold('grab', [[0, 0.3, 4], [0.5, 0.6, 4]], [0, 0, -1], 36);
        else await s3.frames(4);
      }, second);
      const points = alivePositions((await slots()).position);
      notFinite += points.filter((v) => !Number.isFinite(v)).length;
      compressions.push(compression(points));
    }
    const end = await slots();
    const emitted = end.flags.length;
    let thrownOut = 0;
    for (let i = 0; i < emitted; i++) {
      const [x, z, mass] = [end.position[i * 4]!, end.position[i * 4 + 2]!, end.position[i * 4 + 3]!];
      if (mass === 0 && Math.max(Math.abs(x), Math.abs(z)) > 1.6) thrownOut++;
    }
    const result = {
      emitted, notFinite, thrownOut: thrownOut / emitted, meanCompression: compressions.reduce((a, b) => a + b, 0) / compressions.length,
      worstCompression: Math.max(...compressions),
    };
    await record(`g7_${fluid}`, result);
    expect(emitted).toBeGreaterThanOrEqual(50_000);
    expect(notFinite).toBe(0);
    expect(result.thrownOut).toBeLessThanOrEqual(0.03);
    expect(result.meanCompression).toBeLessThanOrEqual(0.05);
  });
}

/** Root mean square distance of the particles from their middle, seen from above. */
function spread(points: Float32Array): number {
  const count = points.length / 4;
  const mean = [0, 2].map((k) => points.filter((_, i) => i % 4 === k).reduce((a, b) => a + b, 0) / count);
  let sum = 0;
  for (let i = 0; i < count; i++) sum += (points[i * 4]! - mean[0]!) ** 2 + (points[i * 4 + 2]! - mean[1]!) ** 2;
  return Math.sqrt(sum / count);
}

test('viscosity and surface tension narrow the spread', async () => {
  const result: Record<string, number> = {};
  for (const [name, patch] of [
    ['viscosity0', { 'fluid.water.viscosity': 0 }], ['viscosity1', { 'fluid.water.viscosity': 1 }],
    ['tension0', { 'fluid.water.surfaceTension': 0 }], ['tension1', { 'fluid.water.surfaceTension': 1 }],
  ] as const) {
    result[name] = spread((await ball('water', patch, 30)).points);
  }
  await record('spread', result);
  expect(result['viscosity1']).toBeLessThan(0.9 * result['viscosity0']!);
  expect(result['tension1']).toBeLessThan(0.95 * result['tension0']!);
});

test('stickiness slows the slide down a sphere', async () => {
  const speeds: number[] = [];
  for (const stickiness of [0, 1]) {
    speeds.push(await page.evaluate(async (value) => {
      const s3 = window.s3!;
      await s3.load('sphere');
      s3.set({ 'fluid.ink.stickiness': value });
      s3.reset();
      await s3.pour([0.05, 1.2, 0.15], 30);
      await s3.frames(20);
      const p = await s3.particles();
      let speed = 0;
      for (let i = 0; i < p.count; i++) speed += Math.hypot(p.velocity[i * 4]!, p.velocity[i * 4 + 1]!, p.velocity[i * 4 + 2]!);
      return speed / p.count;
    }, stickiness));
  }
  await record('slide', { stickiness0: speeds[0], stickiness1: speeds[1] });
  expect(speeds[1]).toBeLessThan(0.5 * speeds[0]!);
});

test('stringiness alone gives longer strings', async () => {
  const longest: number[] = [];
  for (const stringiness of [0, 1]) {
    const { reach } = await drip({ 'fluid.glue.stringiness': stringiness, 'fluid.glue.elasticity': 0 }, 24);
    longest.push(Math.max(...reach));
  }
  await record('strings', { stringiness0: longest[0], stringiness1: longest[1] });
  expect(longest[1]).toBeGreaterThan(1.3 * longest[0]!);
});

test('elasticity makes a dropped ball rebound higher', async () => {
  const rebounds: number[] = [];
  for (const elasticity of [0, 1]) {
    rebounds.push(await page.evaluate(async ({ value, slab }) => {
      const s3 = window.s3!;
      await s3.load(slab);
      s3.set({ 'pour.fluid': 'jelly', 'fluid.jelly.elasticity': value });
      const top = s3.surface(0, 0, 1)!;
      await s3.place([0, top + 0.3, 0], (a, b, c) => Math.hypot(a, b, c) <= 0.07, Infinity);
      // Springs form before the ball lands.
      const heights: number[] = [];
      for (let frame = 0; frame < 60; frame += 2) {
        await s3.frames(2);
        const s = await s3.slots();
        let sum = 0, count = 0;
        for (let i = 0; i < s.flags.length; i++) {
          if (s.position[i * 4 + 3]! > 0) {
            sum += s.position[i * 4 + 1]!;
            count++;
          }
        }
        heights.push(sum / count - top);
      }
      const lowest = heights.indexOf(Math.min(...heights.slice(0, 20)));
      return Math.max(...heights.slice(lowest)) - heights[lowest]!;
    }, { value: elasticity, slab: SLAB }));
  }
  await record('rebound', { elasticity0: rebounds[0], elasticity1: rebounds[1] });
  expect(rebounds[1]).toBeGreaterThan(rebounds[0]! + 0.01);
});

test('blow pushes the fluid, wipe removes it, and reset empties everything', async () => {
  const result = await page.evaluate(async (slab) => {
    const s3 = window.s3!;
    await s3.load(slab);
    const top = s3.surface(0, 0, 1)!;
    const middle = async () => {
      const p = await s3.particles();
      let x = 0;
      for (let i = 0; i < p.count; i++) x += p.position[i * 4]!;
      return x / p.count;
    };
    await s3.pour([0, top + 0.45, 0], 40);
    await s3.frames(60);
    const before = await middle();
    const ahead = [-2, top + 0.03, 0] as const;
    await s3.hold('blow', [ahead, ahead], [1, 0, 0], 30);
    const after = await middle();
    const wet = (await s3.particles()).count;
    const down = [after, top + 2, 0] as const;
    await s3.hold('wipe', [down, down], [0, -1, 0], 4);
    await s3.frames(4);
    const wiped = (await s3.particles()).count;
    s3.reset('all');
    await s3.frames(2);
    return { before, after, wet, wiped, left: s3.counts(), live: s3.stats().liveParticles, nozzle: s3.nozzle() };
  }, SLAB);
  await record('tools', result);
  expect(result.after - result.before).toBeGreaterThan(0.02);
  expect(result.wiped).toBeLessThan(0.8 * result.wet);
  expect(result).toMatchObject({ left: { particles: 0, strings: 0 }, live: 0, nozzle: null });
});

for (const [under, over] of [['glue', 'ink'], ['jelly', 'water']] as const) {
  test(`${over} poured onto ${under} stays stable`, async () => {
    await page.evaluate(async ({ first, second, slab }) => {
      const s3 = window.s3!;
      // On the flat slab, because a lump of jelly can topple off the thin tube of the knot.
      await s3.load(slab);
      const y = s3.surface(0, 0, 1)! + 0.45;
      s3.set({ 'pour.fluid': first });
      await s3.pour([0, y, 0], 60);
      await s3.frames(30);
      s3.set({ 'pour.fluid': second });
      await s3.pour([0, y, 0], 60);
    }, { first: under, second: over, slab: SLAB });
    const worst = { compression: 0, speed: 0 };
    let sum = 0;
    const kinds = new Set<number>();
    for (let sample = 0; sample < 8; sample++) {
      const { position, velocity, flags } = await slots();
      const points = alivePositions(position);
      expect(points.every(Number.isFinite)).toBe(true);
      const now = compression(points);
      sum += now;
      worst.compression = Math.max(worst.compression, now);
      for (let i = 0; i < flags.length; i++) {
        if (!(position[i * 4 + 3]! > 0)) continue;
        kinds.add(flags[i]! & 3);
        worst.speed = Math.max(worst.speed, Math.hypot(velocity[i * 4]!, velocity[i * 4 + 1]!, velocity[i * 4 + 2]!));
      }
      await page.evaluate(() => window.s3!.frames(10));
    }
    await record(`mix_${over}_on_${under}`, { meanCompression: sum / 8, ...worst, kinds: [...kinds] });
    expect(kinds).toEqual(new Set([FLUID_IDS.indexOf(under), FLUID_IDS.indexOf(over)]));
    // The measure and the limit of G7: the mean over the samples.
    expect(sum / 8).toBeLessThanOrEqual(0.05);
    // Nothing flies faster than a fall from the nozzle to the bottom of the scene.
    expect(worst.speed).toBeLessThanOrEqual(8);
  });
}

test('every built-in object stays stable', async () => {
  test.setTimeout(600_000);
  const result: Record<string, object> = {};
  for (const object of ['knot', 'sphere', 'vase', 'balloonDog', 'statue'] as const) {
    await page.evaluate(async (kind) => {
      const s3 = window.s3!;
      await s3.load(kind);
      for (const id of ['ink', 'glue', 'jelly', 'water'] as const) {
        s3.set({ 'pour.fluid': id });
        await s3.hold('pour', [[-0.3, 1.2, 4], [0.3, 0.9, 4]], [0, 0, -1], 45);
        await s3.hold('pour', [[0, 0.2, 4], [0.2, 0.3, 4]], [0, 0, -1], 15);
      }
      await s3.frames(60);
    }, object);
    const points = alivePositions((await slots()).position);
    const measured = { live: points.length / 4, finite: points.every(Number.isFinite), compression: compression(points) };
    result[object] = measured;
    expect(measured.finite, object).toBe(true);
    expect(measured.live, object).toBeGreaterThan(200);
    expect(measured.compression, object).toBeLessThanOrEqual(0.05);
  }
  await record('objects', result);
});

/** Saves a picture from a camera above the pouring spot on the knot, or from the given one. */
async function shot(name: string, eye: [number, number, number] = [0.75, 1.25, 1.75], at: [number, number, number] = [0.3, 0.55, 0.2]) {
  const png = await page.evaluate(([e, a]) => window.s3!.view(e!, a!), [eye, at]);
  await writeFile(`${SHOTS}${name}.png`, Buffer.from(png.split(',')[1]!, 'base64'));
}

/** Pours one fluid with a ray through (x, y) for a number of frames, and leaves the button down. */
const stream = (fluid: string, x: number, frames: number) => page.evaluate(([id, at, count]) => {
  const s3 = window.s3!;
  s3.set({ 'pour.fluid': id as 'ink' });
  const pointer = { tool: 'pour' as const, origin: [at as number, 1.1, 4] as const, direction: [0, 0, -1] as const };
  s3.step({ ...pointer, phase: 'down' });
  for (let i = 1; i < (count as number); i++) s3.step({ ...pointer, phase: 'move' });
  return s3.settle();
}, [fluid, x, frames] as const);

for (const fluid of FLUID_IDS) {
  test(`screenshots, ${fluid}`, async () => {
    await page.evaluate(() => window.s3!.load('knot'));
    await stream(fluid, 0.35, 45);
    await shot(`rope-${fluid}`);
    await page.evaluate(() => window.s3!.frames(45));
    await shot(`landed-${fluid}`, [0.8, 1.15, 1.35], [0.33, 0.5, 0.2]);
  });
}

test('screenshots, ink running down and two fluids', async () => {
  await page.evaluate(() => window.s3!.load('knot'));
  await stream('ink', 0.35, 100);
  await page.evaluate(() => window.s3!.frames(140));
  await shot('fingers-ink', [0.9, 0.75, 2], [0.3, 0.3, 0.2]);
  await page.evaluate(() => {
    window.s3!.reset('fluid');
  });
  await stream('glue', 0.31, 60);
  await stream('ink', 0.39, 45);
  await shot('two-fluids');
});

test('screenshots, strings of glue', async () => {
  await drip({}, 3);
  await shot('strings-glue', [0, -0.35, 1.3], [0, -0.35, 0]);
});
