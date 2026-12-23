// Part F3b: how smooth the surface is that the renderer makes of the real simulation. The numbers come from the passes
// of the fluid, not from the picture, so that reflections and shadows do not count. "Before" stands for commit 3a8aa79.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, preview } from 'vite';
import type { SettingsPatch } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import type { AppServer } from '../helpers/server';
import type { SimApi } from './s3/sim';
import type { PassApi } from './f3b/page';

declare global {
  interface Window {
    s3?: SimApi;
    passes?: PassApi;
  }
}
type Spot = readonly [number, number, number];
type View = readonly [eye: Spot, at: Spot, fov: number];

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/f3b/', import.meta.url));
const ROPE: View = [[0.55, 1.15, 1.6], [0.35, 0.78, 0.1], 35];
const POOL: View = [[0.8, 1.15, 1.35], [0.33, 0.55, 0.2], 35];
const WHOLE: View = [[0.7, 0.9, 2.9], [0, 0, 0], 40];

let server: AppServer;
let errors: string[];
test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
  const root = fileURLToPath(new URL('.', import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-f3b-'));
  const shared = { root, configFile: false, logLevel: 'error' } as const;
  await build({ ...shared, build: { outDir, emptyOutDir: true, target: 'esnext', chunkSizeWarningLimit: 2000, rollupOptions: { input: join(root, 'f3b/page.html') } } });
  const running = await preview({ ...shared, build: { outDir }, preview: { port: 0, host: '127.0.0.1' } });
  const address = running.httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('preview server has no port');
  server = {
    url: `http://127.0.0.1:${address.port}/f3b/page.html`,
    async close() {
      await running.close();
      await rm(outDir, { recursive: true, force: true });
    },
  };
});
test.afterAll(() => server?.close());
test.beforeEach(async ({ page }) => {
  errors = collectErrors(page);
  await page.goto(server.url);
  await page.waitForFunction(() => window.s3 !== undefined && window.passes !== undefined);
  await page.evaluate(() => window.s3!.load('knot'));
});
test.afterEach(async ({ page }) => {
  expect([...errors, ...(await page.evaluate(() => window.s3!.errors))]).toEqual([]);
});

const set = (page: Page, patch: SettingsPatch) => page.evaluate((p) => window.s3!.set(p), patch);
/** Holds the button for a number of frames, while the pointer goes from one x to another. */
async function pour(page: Page, fluid: string, frames: number, from = 0.35, to = from): Promise<void> {
  await set(page, { 'pour.fluid': fluid as 'ink' });
  await page.evaluate(async ([a, b, count]) => {
    for (let i = 0; i < count!; i++) {
      const x = a! + ((b! - a!) * i) / count!;
      window.s3!.step({ tool: 'pour', phase: i === 0 ? 'down' : 'move', origin: [x, 1.1, 4], direction: [0, 0, -1] });
      if (i % 8 === 7) await window.s3!.settle();
    }
    await window.s3!.settle();
  }, [from, to, frames]);
}
async function shoot(page: Page, name: string, [eye, at, fov]: View): Promise<void> {
  const png = await page.evaluate(([e, a, f]) => window.s3!.view(e, a, f, 1280), [eye, at, fov] as const);
  await writeFile(`${SHOTS}${name}.png`, Buffer.from(png.split(',')[1]!, 'base64'));
}

/**
 * Along the rope: how far its outline strays from a smooth curve, in pixels, and how far the direction of its surface
 * strays from one round body, whose normal goes evenly from the left outline to the right one.
 */
const measureRope = (page: Page) => page.evaluate(async () => {
  const { width, height, data } = await window.passes!.read('fluid surface');
  const rows: { left: number; right: number; bumps: number }[] = [];
  for (let y = Math.round(height * 0.25); y < height * 0.56; y++) {
    // The widest run of fluid is the rope. Loose drops that fly beside it have an outline of their own.
    let [left, right] = [0, -1];
    for (let x = Math.round(width * 0.4), from = x; x < width * 0.6; x++) {
      if (!(data[(y * width + x) * 4 + 2]! > 0.5)) from = x + 1;
      else if (x - from > right - left) [left, right] = [from, x];
    }
    // Turns back of the normal from left to right. One round body has none.
    let bumps = 0;
    for (let x = left + 3; x < right - 2; x++) bumps += Math.max(0, data[(y * width + x) * 4]! - data[(y * width + x + 1) * 4]!);
    // The outline between two pixels.
    const cross = (a: number, b: number) => {
      const [p, q] = [data[(y * width + a) * 4 + 2]!, data[(y * width + b) * 4 + 2]!];
      return a + ((0.5 - p) / (q - p)) * (b - a);
    };
    rows.push({ left: cross(left, left - 1), right: cross(right, right + 1), bumps });
  }
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  // Over 21 rows, two particles: a strand that falls in a bend is no fault of its surface. Most of the outline counts, not
  // the few rows where a drop touches it.
  const stray = (values: number[]) => values.slice(10, -10).map((v, i) => Math.abs(v - mean(values.slice(i, i + 21)))).sort((p, q) => p - q)[Math.floor((values.length - 20) * 0.8)]!;
  return { rows: rows.length, wave: (stray(rows.map((r) => r.left)) + stray(rows.map((r) => r.right))) / 2, bumps: mean(rows.map((r) => r.bumps)) };
});

for (const fluid of ['ink', 'jelly', 'glue'] as const) test(`a falling rope of ${fluid} is one smooth round body`, async ({ page }) => {
  await pour(page, fluid, 45);
  await shoot(page, `rope-${fluid}`, ROPE);
  const rope = await measureRope(page);
  console.log(`rope ${fluid}: outline strays ${rope.wave.toFixed(3)} px, normal turns back by ${rope.bumps.toFixed(4)}`);
  expect(rope.rows).toBeGreaterThan(150);
  // Twelve runs each. Before: 0.156 to 0.186 pixels. Now: 0.085 to 0.093.
  expect(rope.wave).toBeLessThan(0.13);
  // Before: 0.22 to 0.57. Now: 0.02.
  expect(rope.bumps).toBeLessThan(0.1);
});

/**
 * Of the pool: how far each stretch of its outline moves, in pixels, when it is smoothed over half a particle, and the fine pattern of the
 * normal inside of it: its distance from the mean of its four neighbours three pixels away.
 */
const measurePool = (page: Page) => page.evaluate(async () => {
  const { width, height, data } = await window.passes!.read('fluid surface');
  const top = Math.round(height * 0.47);
  // Two outlines: the drawn one, and that of the shape blurred over 5 pixels, half a particle. A wider blur would measure the corners of the pool.
  const shape = new Float32Array(width * height);
  // Only the pool itself, from its middle outwards: loose drops beside it have an outline of their own.
  const open = [Math.round(height * 0.6) * width + Math.round(width * 0.47)];
  while (open.length > 0) {
    const i = open.pop()!;
    if (shape[i] === 1 || !(data[i * 4 + 2]! > 0.5)) continue;
    shape[i] = 1;
    open.push(i - 1, i + 1, i - width, i + width);
  }
  const blurred = (from: Float32Array, step: number, sigma: number) => from.map((_, i) => {
    let [sum, all] = [0, 0];
    for (let k = -3 * sigma; k <= 3 * sigma; k++) {
      const w = Math.exp(-(k * k) / (2 * sigma * sigma));
      sum += (from[i + k * step] ?? 0) * w;
      all += w;
    }
    return sum / all;
  });
  const soft = blurred(blurred(shape, 1, 5), width, 5);
  // Well inside of the rounded rim.
  const deep = blurred(blurred(shape, 1, 12), width, 12);
  const inPool = (x: number, y: number) => y > top && y < height * 0.85 && x > width * 0.3 && x < width * 0.65;
  /** For each square of 40 pixels: how many pixels change sides, and how many lie on the outline. */
  const squares = new Map<number, [moved: number, edge: number]>();
  const pattern: number[] = [];
  for (let y = 4; y < height - 4; y++) for (let x = 4; x < width - 4; x++) {
    if (!inPool(x, y)) continue;
    const i = y * width + x;
    const place = Math.floor(y / 40) * 100 + Math.floor(x / 40);
    const square = squares.get(place) ?? [0, 0];
    squares.set(place, square);
    if ((shape[i]! > 0.5) !== (soft[i]! > 0.5)) square[0]++;
    if (shape[i] !== shape[i + 1] || shape[i] !== shape[i + width]) square[1]++;
    if (deep[i]! < 0.995) continue;
    const off = (k: number) => {
      const at = (dx: number, dy: number) => data[((y + dy) * width + x + dx) * 4 + k]!;
      return at(0, 0) - (at(3, 0) + at(-3, 0) + at(0, 3) + at(0, -3)) / 4;
    };
    pattern.push(Math.hypot(off(0), off(1)));
  }
  const rough = [...squares.values()].filter(([, edge]) => edge >= 20).map(([moved, edge]) => moved / edge);
  // Drops that lie on the pool are no pattern, so most of the surface counts and not the few places that differ most.
  return { rough, pattern: pattern.sort((a, b) => a - b)[Math.floor(pattern.length * 0.8)]!, inside: pattern.length };
});

for (const fluid of ['ink', 'glue'] as const) test(`a landed pool of ${fluid} has a smooth outline and no pattern in its surface`, async ({ page }) => {
  // Every pour lands a little differently, and a splash can touch the pool: three pours, and the middle one of all stretches.
  const pools: Awaited<ReturnType<typeof measurePool>>[] = [];
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.s3!.load('knot'));
    await pour(page, fluid, 100);
    await shoot(page, `landed-${fluid}`, POOL);
    pools.push(await measurePool(page));
    expect(pools[i]!.inside).toBeGreaterThan(10_000);
  }
  const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const [rough, pattern] = [middle(pools.flatMap((pool) => pool.rough)), middle(pools.map((pool) => pool.pattern))];
  console.log(`pool ${fluid}: outline moves ${rough.toFixed(3)} px when smoothed, pattern of the normal ${pattern.toFixed(5)}`);
  // Eight runs each. Before: ink 0.21 to 0.31, glue 0.15 to 0.18. Now: ink 0.09 to 0.16, glue 0.09 to 0.11.
  expect(rough).toBeLessThan({ ink: 0.19, glue: 0.14 }[fluid]);
  // Before: 0.0041 to 0.0096. Now: 0.0013 to 0.0026.
  expect(pattern).toBeLessThan(0.0035);
});

test('a pool does not flicker while the camera turns slowly', async ({ page }) => {
  await pour(page, 'glue', 100);
  // The second difference over three frames is what does not follow the steady turn.
  const change = await page.evaluate(async () => {
    const frames: Float32Array[] = [];
    let size = [0, 0];
    for (let i = 0; i < 6; i++) {
      const a = 0.55 + i * 0.0006;
      await window.s3!.view([0.33 + 1.29 * Math.sin(a), 1.15, 0.2 + 1.29 * Math.cos(a)], [0.33, 0.55, 0.2], 35, 1280);
      const { width, height, data } = await window.passes!.read('fluid surface');
      frames.push(data);
      size = [width, height];
    }
    const changes: number[] = [];
    for (let f = 1; f < 5; f++) for (let i = 0; i < size[0]! * size[1]!; i++) {
      const [p, q, r] = [frames[f - 1]!, frames[f]!, frames[f + 1]!];
      if (Math.min(p[i * 4 + 2]!, q[i * 4 + 2]!, r[i * 4 + 2]!) < 0.9) continue;
      changes.push(Math.hypot(p[i * 4]! - 2 * q[i * 4]! + r[i * 4]!, p[i * 4 + 1]! - 2 * q[i * 4 + 1]! + r[i * 4 + 1]!));
    }
    // The edge of a tiny drop moves by a whole pixel at a time, so a mean would only measure how many drops there are.
    return changes.sort((x, y) => x - y)[Math.floor(changes.length * 0.99)]!;
  });
  console.log(`turning: normal flickers by ${change.toFixed(5)}`);
  // Before: 0.017 to 0.032. Now: 0.003 to 0.010.
  expect(change).toBeLessThan(0.013);
});

test('the other pictures', async ({ page }) => {
  test.setTimeout(120_000);
  const again = () => page.evaluate(() => window.s3!.reset('fluid'));
  await pour(page, 'water', 100);
  await shoot(page, 'landed-water', POOL);
  await again();
  await pour(page, 'glue', 60, 0.31);
  await pour(page, 'ink', 45, 0.39);
  await shoot(page, 'two-fluids', POOL);
  await again();
  await pour(page, 'ink', 110, -0.1, 0.45);
  await shoot(page, 'pour-moving', WHOLE);
  await set(page, { 'style.mode': 'toon' });
  await shoot(page, 'toon-pour', WHOLE);
});
