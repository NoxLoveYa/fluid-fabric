// Part S3: the threads of a stringy fluid. A drop of glue that hangs under the slab has to sag, neck down to a thin
// strand, and break late; ink, water and jelly make no strand. With screenshots of each.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import type { AppServer } from '../helpers/server';
import { SLAB } from './s3/objects';
import { startFluidServer } from './s3/server';
import type {} from './s3/sim';
import { hanging, type Hanging } from './s3/threads';

const RESULTS = fileURLToPath(new URL('../../artifacts/s3/', import.meta.url));
const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s3c/', import.meta.url));
const SPACING = 0.0125;
/** The placed drop: a flat pool against the slab, and a ball under its middle. */
const BALL = 0.075;
const POOL = 3.5 * SPACING;
/** Width of the ball as it is drawn. */
const WIDTH = 2 * (BALL + 0.8 * SPACING);
/** Frames between two looks, and looks in 3 s. */
const EVERY = 2;
const LOOKS = 90;

let server: AppServer;
let page: Page;
let errors: string[];

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => {
  server = await startFluidServer();
  page = await browser.newPage();
  errors = collectErrors(page);
  await mkdir(RESULTS, { recursive: true });
  await mkdir(SHOTS, { recursive: true });
});
test.afterAll(async () => {
  await page?.close();
  await server?.close();
});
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

/** Places the drop, and returns the height of the underside of the slab and the particles of the ball. */
async function place(fluid: string, settings: Record<string, number>) {
  return page.evaluate(async ({ id, patch, slab, ball, pool, spacing }) => {
    const s3 = window.s3!;
    await s3.load(slab);
    s3.set({ 'pour.fluid': id as 'glue', ...patch });
    const y = s3.surface(0, 0, -1)!;
    const under = -pool - ball + 0.01;
    await s3.place([0, y, 0], (a, b, c) => (b <= -0.5 * spacing && b >= -pool && Math.hypot(a, c) <= 0.12)
      || Math.hypot(a, b - under, c) <= ball, Infinity);
    const { position } = await s3.slots();
    const drop: number[] = [];
    for (let i = 0; i < position.length / 4; i++) if (position[i * 4 + 1]! < y - pool - 0.001) drop.push(i);
    return { top: y, drop };
  }, { id: fluid, patch: settings, slab: SLAB, ball: BALL, pool: POOL, spacing: SPACING });
}

/**
 * Watches the drop for 3 s. The first look comes after one step, when the order of the particles that are drawn is the
 * order in which they were sorted: the drop is followed by place, so `drop` holds slots and each look maps them.
 */
async function watch(fluid: string, settings: Record<string, number> = {}) {
  const { top, drop } = await place(fluid, settings);
  const looks: Hanging[] = [];
  for (let look = 0; look < LOOKS; look++) {
    await page.evaluate((n) => window.s3!.frames(n), EVERY);
    const drawn = await page.evaluate(async (slots) => {
      const s = await window.s3!.drawn(slots);
      return { particles: Array.from(s.particles), a: Array.from(s.a), b: Array.from(s.b), drop: s.drop };
    }, drop);
    // The rows of the neck: from the slab to where the ball begins, which hangs at the end of what is joined.
    looks.push(hanging(drawn, top, 1.75, drawn.drop, (length) => length - WIDTH));
  }
  const brokeAt = looks.findIndex((l) => l.held < 0.5);
  const whole = brokeAt < 0 ? looks : looks.slice(0, brokeAt);
  const seconds = (n: number) => ((n + 1) * EVERY) / 60;
  const long = whole.filter((l) => l.length > 2 * WIDTH);
  return {
    brokeAfterSeconds: brokeAt < 0 ? null : seconds(brokeAt),
    hangLength: Math.max(0, ...whole.map((l) => l.length)),
    narrowest: long.length ? Math.min(...long.map((l) => l.narrowest)) : WIDTH,
    dropWidth: WIDTH,
    lengths: looks.map((l) => Number(l.length.toFixed(3))),
    necks: looks.map((l) => Number(l.narrowest.toFixed(3))),
  };
}

test('a drop of glue hangs on a long thin thread before it breaks', async () => {
  const seen = await watch('glue');
  await record('threads_glue', seen);
  expect(seen.brokeAfterSeconds, 'the thread breaks').not.toBeNull();
  expect(seen.brokeAfterSeconds!).toBeGreaterThanOrEqual(1);
  expect(seen.hangLength).toBeGreaterThanOrEqual(1);
  expect(seen.narrowest, 'a gap in the thread').toBeGreaterThan(0);
  expect(seen.narrowest).toBeLessThanOrEqual(0.25 * seen.dropWidth);
});

test('stringiness sets the length of the thread', async () => {
  const lengths: number[] = [];
  for (const stringiness of [0, 0.5, 1]) {
    lengths.push((await watch('glue', { 'fluid.glue.stringiness': stringiness })).hangLength);
  }
  await record('threads_stringiness', { stringiness: [0, 0.5, 1], lengths });
  expect(lengths[1]).toBeGreaterThan(lengths[0]! + 0.15);
  expect(lengths[2]).toBeGreaterThan(lengths[1]! + 0.3);
});

test('stringiness gives ink and water a thread too', async () => {
  const lengths: Record<string, number[]> = {};
  for (const fluid of ['ink', 'water'] as const) {
    lengths[fluid] = [];
    for (const stringiness of [0, 1]) {
      lengths[fluid].push((await watch(fluid, { [`fluid.${fluid}.stringiness`]: stringiness })).hangLength);
    }
  }
  await record('threads_thin_fluids', lengths);
  for (const [without, with_] of Object.values(lengths)) expect(with_).toBeGreaterThan(without! + 0.3);
});
test('ink, water and jelly make no thread', async () => {
  const result: Record<string, number> = {};
  for (const fluid of ['ink', 'water', 'jelly'] as const) {
    await place(fluid, {});
    await page.evaluate(() => window.s3!.frames(30));
    result[fluid] = await page.evaluate(() => window.s3!.threads());
  }
  await record('threads_none', result);
  expect(result).toEqual({ ink: 0, water: 0, jelly: 0 });
});

test('taking stringiness away lets go of every thread', async () => {
  await place('glue', {});
  await page.evaluate(() => window.s3!.frames(30));
  // Bit 15 of the particle flags: hangs from a thread that gives way, so no spring joins it to the rest.
  const sagging = () => page.evaluate(async () => Array.from((await window.s3!.slots()).flags).filter((f) => f & 32768).length);
  expect(await sagging()).toBeGreaterThan(0);
  await page.evaluate(() => {
    window.s3!.set({ 'fluid.glue.stringiness': 0 });
    return window.s3!.frames(2);
  });
  expect(await sagging()).toBe(0);
});
async function shot(name: string, eye: [number, number, number], at: [number, number, number]) {
  const png = await page.evaluate(([e, a]) => window.s3!.view(e!, a!, 35, 1280), [eye, at]);
  await writeFile(`${SHOTS}${name}.png`, Buffer.from(png.split(',')[1]!, 'base64'));
}

/** Steps to each of the given frames in turn, counted from here, and calls `each` there. */
async function at(frames: readonly number[], each: (frame: number, index: number) => Promise<void>) {
  let done = 0;
  for (const [index, frame] of frames.entries()) {
    await page.evaluate((n) => window.s3!.frames(n), frame - done);
    done = frame;
    await each(frame, index);
  }
}

/** The whole fall under the slab. */
const underSlab = (name: string) => shot(name, [0, -0.8, 2.7], [0, -0.8, 0]);

test('screenshots, a drop of glue under the slab', async () => {
  await place('glue', {});
  // The last one comes right after the break.
  await at([12, 30, 48, 66, 84, 96], (_, i) => underSlab(`strings-${i + 1}`));
});

test('screenshots, stringiness and ink', async () => {
  for (const [name, fluid, settings] of [
    ['stringiness-0', 'glue', { 'fluid.glue.stringiness': 0 }],
    ['stringiness-1', 'glue', { 'fluid.glue.stringiness': 1 }],
    ['ink-drip', 'ink', {}],
  ] as const) {
    await page.reload();
    await page.waitForFunction(() => window.s3 !== undefined);
    await place(fluid, settings);
    await at([30], () => underSlab(name));
  }
});

test('screenshots, glue that drips from the knot', async () => {
  // The same drop as under the slab, at the lowest place of the knot.
  const low = await page.evaluate(async () => {
    const s3 = window.s3!;
    await s3.load('knot');
    s3.set({ 'pour.fluid': 'glue' });
    let best: [number, number, number] = [0, Infinity, 0];
    for (let x = -1; x <= 1; x += 0.05) {
      for (let z = -1; z <= 1; z += 0.05) {
        const y = s3.surface(x, z, -1);
        if (y !== null && y < best[1]) best = [x, y, z];
      }
    }
    await s3.place(best, (a, b, c) => (b <= -0.00625 && b >= -0.04375 && Math.hypot(a, c) <= 0.09)
      || Math.hypot(a, b + 0.10875, c) <= 0.075, Infinity);
    return best;
  });
  const [x, y, z] = low;
  await at([45], () => shot('knot-drip', [x + 0.5, y - 0.1, z + 2.3], [x, y - 0.3, z]));
  // And what a stream does that lands on the knot.
  await page.evaluate(async () => {
    window.s3!.reset('fluid');
    await window.s3!.pour([0.35, 1.1, 0], 100);
  });
  await at([80], () => shot('knot-drip-poured', [0.5, 0.35, 2.1], [0.25, 0.2, 0]));
});

test('screenshots, a stream of glue that is cut off', async () => {
  await page.evaluate(async () => {
    const s3 = window.s3!;
    await s3.load('knot');
    s3.set({ 'pour.fluid': 'glue' });
    await s3.pour([0.35, 1.3, 0], 30);
  });
  expect(await page.evaluate(() => window.s3!.threads()), 'the end of the stream hangs from the nozzle').toBe(1);
  await at([16], () => shot('cut-stream', [0.55, 0.95, 1.7], [0.33, 0.85, 0]));
});
