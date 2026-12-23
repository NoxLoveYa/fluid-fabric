// Part S5: fluid soaks into the fabric, stains it and dries, through the real interface.

import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { FABRIC_TYPE_PATCH } from '../../src/contracts/settings';
import { startProductionServer, type AppServer } from '../helpers/server';
import { startCouplingServer } from './s4/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s5/', import.meta.url));
/** A second copy of the pictures, when the caller names a folder. */
const COPIES = process.env.SHOTS_COPY;
/** Over the top of the front strand of the knot: a pour here falls on it from the pour height. */
const ON_KNOT = [0.35, 1.2] as const;

async function record(name: string, result: unknown): Promise<void> {
  console.log(`${name} ${JSON.stringify(result)}`);
}

async function shoot(name: string, url: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  const path = join(SHOTS, `${name}.png`);
  await writeFile(path, Buffer.from(url.split(',')[1]!, 'base64'));
  if (COPIES) {
    await mkdir(COPIES, { recursive: true });
    await copyFile(path, join(COPIES, `${name}.png`));
  }
}

test.describe('stains', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startCouplingServer(new URL('./s5/', import.meta.url));
  });
  test.afterAll(async () => {
    await server?.close();
  });

  async function open(page: Page): Promise<() => Promise<void>> {
    const console: string[] = [];
    page.on('pageerror', (error) => console.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') console.push(message.text());
    });
    await page.goto(server.url);
    await page.waitForFunction(() => window.s5 !== undefined);
    return async () => expect([...console, ...(await page.evaluate(() => window.s5!.errors))]).toEqual([]);
  }

  test('keeps the volume of the fluid between particles and film on latex', async ({ page }) => {
    const noErrors = await open(page);
    const result = await page.evaluate(async ([x, y]) => {
      const s = window.s5!;
      await s.load('knot');
      await s.restart({ 'fluid.ink.dryingSpeed': 0 });
      s.fabric('latex');
      await s.frames(30);
      await s.pour(x, y, 120);
      // Long enough for particles to give much of their mass, too short for any to drip off and leave the scene.
      await s.frames(60);
      return { ...(await s.volumes()), film: (await s.totals()).film };
    }, ON_KNOT);
    const balance = (result.particles + result.film) / result.poured;
    await record('mass balance', { ...result, balance });
    await noErrors();
    expect(result.film / result.poured, 'a good part is in the film').toBeGreaterThan(0.1);
    expect(Math.abs(balance - 1)).toBeLessThanOrEqual(0.05);
  });

  test('dries: the stain stays, water and film go', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const samples = await page.evaluate(async ([x, y]) => {
      const s = window.s5!;
      await s.load('knot');
      await s.restart({ 'fluid.ink.dryingSpeed': 0.6 });
      s.fabric('nylon');
      await s.frames(30);
      await s.pour(x, y, 150);
      const out = [await s.totals()];
      for (let second = 5; second <= 60; second += 5) {
        await s.frames(300);
        out.push(await s.totals());
      }
      return out;
    }, ON_KNOT);
    const last = samples.at(-1)!;
    const peak = (of: (t: typeof last) => number) => Math.max(...samples.map(of));
    const kept = { pigment: last.pigment / peak((t) => t.pigment), colour: last.colour / peak((t) => t.colour) };
    const left = { water: last.water / peak((t) => t.water), film: last.film / peak((t) => t.film) };
    await record('drying', { atPourEnd: samples[0], after60s: last, kept, left });
    await record('drying series', samples.map((t) => [Math.round(t.pigment), Math.round(t.water), +t.film.toFixed(5)]));
    await noErrors();
    expect(kept.pigment).toBeGreaterThanOrEqual(0.95);
    expect(kept.colour).toBeGreaterThanOrEqual(0.95);
    expect(left.water).toBeLessThanOrEqual(0.2);
    expect(left.film).toBeLessThanOrEqual(0.2);
  });

  test('leaves a feathered edge and specks around the stain after a pour from full height', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async ([x, y]) => {
      const s = window.s5!;
      await s.load('knot');
      await s.restart({ 'pour.height': 1.2 });
      s.fabric('nylon', { 'pour.height': 1.2 });
      await s.frames(30);
      await s.pour(x, y, 150);
      await s.frames(600);
      const widths = await s.edges(1);
      const sizes = await s.islands(0.2);
      return {
        edges: widths.length,
        width: { tenth: widths[Math.floor(widths.length / 10)]!, median: widths[Math.floor(widths.length / 2)]! },
        main: sizes[0]!, specks: sizes.slice(1).filter((size) => size < sizes[0]! / 100).length,
      };
    }, ON_KNOT);
    await record('edge and specks', result);
    await noErrors();
    expect(result.edges, 'rows with an edge').toBeGreaterThan(50);
    expect(result.width.median, 'texels from 80 % to 20 %').toBeGreaterThanOrEqual(4);
    expect(result.specks).toBeGreaterThanOrEqual(5);
  });

  test('has no step where the maps of the knot wrap', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async () => {
      const s = window.s5!;
      await s.load('knot');
      const out = [];
      for (const line of ['around', 'along'] as const) {
        await s.restart();
        s.fabric('nylon');
        await s.frames(30);
        const [x, y] = await s.topOfSeam(line);
        await s.pour(x, y + 0.45, 150);
        await s.frames(600);
        const steps = await s.seams();
        out.push({ line, map: 'stain', ...steps.stain[line]! }, { line, map: 'film', ...steps.film[line]! });
      }
      return out;
    });
    for (const seam of result) await record('seam', seam);
    await noErrors();
    for (const seam of result) {
      const at = `${seam.map} ${seam.line}`;
      // The mean over a hundred texels varies by half from run to run; a fault at the seam shows as several times more.
      expect(seam.mean, at).toBeLessThanOrEqual(2 * seam.ordinaryMean);
      if (seam.map !== 'stain') continue;
      expect(seam.stained, `${at}: the stain lies across the seam`).toBeGreaterThan(40);
      expect(seam.worst, at).toBeLessThanOrEqual(seam.ordinaryWorst);
    }
  });

  test('does not move a dry stain by a drag and a release, and wipes and resets it', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async ([x, y]) => {
      const s = window.s5!;
      await s.load('knot');
      await s.restart({ 'fluid.ink.dryingSpeed': 1 });
      s.fabric('nylon');
      await s.frames(30);
      await s.pour(x, y, 120);
      await s.frames(120);
      s.reset('fluid');
      // Until the last water and film have gone: what changes the stain after that is not drying.
      let dry = await s.totals();
      for (let i = 0; i < 12 && (dry.water > 0 || dry.film > 0); i++) {
        await s.frames(300);
        dry = await s.totals();
      }
      await s.stainChange();
      const rest = await s.fabricPositions();
      let moved = 0;
      await s.play([{
        tool: 'grab', direction: [0, 0, -1], from: 0, to: 60, origin: (t) => [0.35 + 0.35 * t, 0.62 - 0.3 * t, 4],
      }], 50);
      const pulled = await s.fabricPositions();
      for (let i = 0; i < pulled.length; i += 4) {
        moved = Math.max(moved, Math.hypot(pulled[i]! - rest[i]!, pulled[i + 1]! - rest[i + 1]!, pulled[i + 2]! - rest[i + 2]!));
      }
      await s.play([{
        tool: 'grab', direction: [0, 0, -1], from: 0, to: 2, origin: () => [0.6, 0.4, 4],
      }], 3);
      await s.frames(300);
      const change = await s.stainChange();

      await s.play([{
        tool: 'wipe', direction: [0, 0, -1], from: 0, to: 60, origin: (t) => [-0.1 + 0.9 * t, 0.62, 4],
      }], 61);
      const wiped = { ...(await s.totals()), most: await s.stainChange() };
      s.simulation().dispatch({ type: 'reset', scope: 'stains' });
      await s.frames(2);
      return { dry, moved, change, wiped, reset: await s.totals() };
    }, ON_KNOT);
    await record('dry stain', result);
    await noErrors();
    expect(result.dry.water, 'dry before the drag').toBe(0);
    expect(result.moved, 'the fabric was pulled').toBeGreaterThan(0.1);
    expect(result.change).toBeLessThanOrEqual(0.001);
    expect(result.wiped.most, 'the stain under the brush fades').toBeGreaterThan(0.3);
    expect(result.wiped.pigment).toBeLessThan(result.dry.pigment);
    expect(result.reset).toEqual({ film: 0, pigment: 0, colour: 0, water: 0 });
  });

  test('keeps most of a particle in a fine weave that it soaks through', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async ([x, y]) => {
      const s = window.s5!;
      await s.load('knot');
      await s.restart();
      // No particle passes the openings of lace, so one that has crossed it has soaked through.
      s.fabric('lace');
      await s.frames(30);
      await s.pour(x, y, 400);
      await s.frames(180);
      const now = await s.living();
      let through = 0;
      let heaviest = 0;
      for (let i = 0; i < now.count; i++) {
        if (!(now.flags[i]! & 256)) continue;
        through++;
        heaviest = Math.max(heaviest, now.position[4 * i + 3]!);
      }
      return { through, heaviest };
    }, ON_KNOT);
    await record('seeping', result);
    await noErrors();
    expect(result.through, 'particles that came out on the other side').toBeGreaterThan(5);
    expect(result.heaviest, 'the share of its mass that one takes through').toBeLessThanOrEqual(0.25);
  });

  test('weighs wet fabric down, which comes home when the stains are reset', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async ([x, y]) => {
      const s = window.s5!;
      await s.load('knot');
      // Ink that does not dry stays in the fibres.
      await s.restart({ 'fluid.ink.dryingSpeed': 0 });
      s.fabric('knit', { 'fluid.ink.dryingSpeed': 0 });
      await s.frames(180);
      const rest = await s.fabricPositions();
      const off = async () => {
        const now = await s.fabricPositions();
        let most = 0;
        for (let i = 0; i < now.length; i += 4) {
          most = Math.max(most, Math.hypot(now[i]! - rest[i]!, now[i + 1]! - rest[i + 1]!, now[i + 2]! - rest[i + 2]!));
        }
        return most;
      };
      await s.pour(x, y, 150);
      s.reset('fluid');
      await s.frames(240);
      const wet = await off();
      s.simulation().dispatch({ type: 'reset', scope: 'stains' });
      await s.frames(240);
      return { wet, home: await off() };
    }, ON_KNOT);
    await record('wet weight', result);
    await noErrors();
    expect(result.wet, 'sag of the wet fabric').toBeGreaterThan(4 * result.home);
    expect(result.home).toBeLessThanOrEqual(0.005);
  });

  test('leaves a wet trace on the object under a net, and clears it with the stains', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async ([x, y]) => {
      const s = window.s5!;
      await s.load('knot');
      await s.restart();
      s.fabric('fishnet');
      await s.frames(30);
      const before = await s.traced();
      await s.pour(x, y, 150);
      s.reset('fluid');
      await s.frames(60);
      const after = await s.traced();
      s.simulation().dispatch({ type: 'reset', scope: 'stains' });
      await s.frames(2);
      return { before, after, reset: await s.traced() };
    }, ON_KNOT);
    await record('object trace', result);
    await noErrors();
    expect(result.before).toBe(0);
    expect(result.after).toBeGreaterThan(100);
    expect(result.reset).toBe(0);
  });

  test('takes the pictures', async ({ page }) => {
    test.setTimeout(300_000);
    const noErrors = await open(page);
    const pictures = await page.evaluate(async ([x, y]) => {
      const s = window.s5!;
      const light = { 'fabric.color': '#e8e2da' } as const;
      const wide = () => s.view([0.6, 1.3, 1.5], [0.3, 0.4, 0.2], 40);
      const near = () => s.view([0.5, 1.0, 0.95], [0.32, 0.45, 0.2], 40);
      const out: Record<string, string> = {};
      await s.load('knot');
      const pourOn = async (type: 'nylon' | 'knit' | 'fishnet', patch: Parameters<typeof s.fabric>[1], count: number) => {
        await s.restart({ 'fluid.ink.dryingSpeed': 0.15, ...patch });
        s.fabric(type, patch);
        await s.frames(30);
        await s.pour(x, y, count);
        await s.frames(120);
      };
      for (const type of ['nylon', 'knit'] as const) {
        // Knit shows a stain best; nylon is sheer.
        const suffix = type === 'knit' ? '' : `-${type}`;
        await pourOn(type, light, 150);
        out[`stain-wet${suffix}`] = wide();
        out[`stain-wet-close${suffix}`] = near();
        s.set({ 'fluid.ink.dryingSpeed': 1 });
        s.reset('fluid');
        for (let i = 0; i < 10; i++) await s.frames(300);
        out[`stain-dry${suffix}`] = wide();
        out[`stain-close${suffix}`] = near();
      }
      // Clear water only darkens: it shows on a coloured cloth.
      await pourOn('knit', { 'fabric.color': '#8a2f3a', 'pour.fluid': 'water' }, 150);
      s.reset('fluid');
      await s.frames(30);
      out['stain-water'] = wide();
      await s.frames(1800);
      out['stain-water-later'] = wide();
      // A pour from full height, which throws specks around the spot.
      await s.restart({ 'fluid.ink.dryingSpeed': 1, 'pour.height': 1.2 });
      s.fabric('knit', { ...light, 'pour.height': 1.2 });
      await s.frames(30);
      await s.pour(x, y + 0.45, 90);
      s.reset('fluid');
      await s.frames(900);
      out.specks = wide();
      await pourOn('fishnet', light, 120);
      out['wet-net'] = near();
      await pourOn('fishnet', {}, 120);
      out['wet-net-black'] = near();
      // The particles gone: what shows between the cords is the trace that they left on the object.
      s.reset('fluid');
      await s.frames(30);
      out['object-film-through-net'] = s.view([0.47, 0.82, 0.62], [0.35, 0.5, 0.22], 40);
      return out;
    }, ON_KNOT);
    for (const [name, url] of Object.entries(pictures)) await shoot(name, url);
    await noErrors();
  });
});

test('the whole app shows the stain of a pour', async ({ page }) => {
  test.setTimeout(180_000);
  const server = await startProductionServer();
  try {
    await page.goto(`${server.url}?tier=high&test=1`);
    await page.waitForFunction(() => window.__fluidFabric !== undefined);
    const errors = await page.evaluate(async (patch) => {
      const app = window.__fluidFabric!;
      await app.ready;
      app.patchSettings({ ...patch, 'fabric.type': 'knit', 'fabric.color': '#e8e2da' });
      await app.advance(60);
      app.pointer({ phase: 'down', x: 0.54, y: 0.35 });
      await app.advance(150);
      app.pointer({ phase: 'up', x: 0.54, y: 0.35 });
      await app.advance(600);
      return app.errors;
    }, FABRIC_TYPE_PATCH.knit);
    await shoot('app-stain', `,${(await page.screenshot()).toString('base64')}`);
    expect(errors).toEqual([]);
  } finally {
    await server.close();
  }
});
