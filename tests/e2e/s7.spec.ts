// Part S7: the CPU fabric and fluid of the WebGL2 fallback in the app, and pictures next to the WebGPU simulation.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { PerspectiveCamera, Vector3 } from 'three';
import { FABRIC_TYPES, FLUID_IDS } from '../../src/contracts/settings';
import type { PointerPhase } from '../../src/contracts/simulation';
import type { UiTool } from '../../src/contracts/testHook';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s7/', import.meta.url));
/** Built-in objects, without the upload. */
const OBJECTS = ['knot', 'sphere', 'vase', 'balloonDog', 'statue'] as const;

type World = readonly [number, number, number];
/** On the outer right strand of the knot, which faces the camera. */
const STRAND: World = [0.75, 0.1, 0.2];
const TENT: World = [1.08, 0.2, 0.28];
/** On top of the knot: a pour there runs over the strands and down. */
const CROWN: World = [0.1, 0.72, 0.2];

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

async function open(page: Page, query = 'backend=webgl2') {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&${query}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);
  // The loading screen fades out after that, and would be in the pictures.
  await expect(page.locator('#loading')).toHaveCount(0);
  return {
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    },
  };
}

/** Where the camera that the stage starts with shows a point of the scene, as fractions of the canvas. */
function onScreen(point: World): { x: number; y: number } {
  const camera = new PerspectiveCamera(40, 1280 / 720, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const { x, y } = new Vector3(...point).project(camera);
  return { x: (x + 1) / 2, y: (1 - y) / 2 };
}

const advance = (page: Page, frames: number) => page.evaluate((n) => window.__fluidFabric!.advance(n), frames);
const send = (page: Page, tool: UiTool, phase: PointerPhase, point: World) => page.evaluate(([t, sample]) => {
  window.__fluidFabric!.setTool(t);
  window.__fluidFabric!.pointer(sample);
}, [tool, { phase, ...onScreen(point) }] as const);

/** Presses at the first point and moves to the last one, one frame at a time. The pointer stays down. */
async function drag(page: Page, tool: UiTool, frames: number, from: World, to: World): Promise<void> {
  await send(page, tool, 'down', from);
  await advance(page, 1);
  for (let i = 1; i <= frames; i++) {
    await send(page, tool, 'move', from.map((value, k) => value + ((to[k]! - value) * i) / frames) as unknown as World);
    await advance(page, 1);
  }
}

/** The farthest that any vertex is from where it was when the page was loaded, and the torn cells. */
const measure = (page: Page) => page.evaluate(async () => {
  const { simulation } = window.__fluidFabric!;
  const now = await simulation.readback('fabric.position');
  const held = window as unknown as { rest?: Float32Array };
  held.rest ??= now;
  let moved = 0;
  for (let i = 0; i < now.length; i += 4) {
    moved = Math.max(moved, Math.hypot(now[i]! - held.rest[i]!, now[i + 1]! - held.rest[i + 1]!, now[i + 2]! - held.rest[i + 2]!));
  }
  const cells = await simulation.readback('fabric.cellMap');
  let torn = 0;
  for (let i = 0; i < cells.length; i += 4) torn += cells[i] === 0 ? 1 : 0;
  return { moved, torn, finite: now.every(Number.isFinite) };
});

const liveParticles = (page: Page) => page.evaluate(() => window.__fluidFabric!.simulation.stats.liveParticles);

/** Holds the pour tool on a place for so many frames. The pointer stays down. */
async function pour(page: Page, frames: number, point: World = CROWN): Promise<void> {
  await send(page, 'pour', 'down', point);
  await advance(page, frames);
}

/** The whole app, with the interface. */
async function shoot(page: Page, name: string): Promise<Buffer> {
  await advance(page, 2);
  await mkdir(SHOTS, { recursive: true });
  return page.screenshot({ path: `${SHOTS}${name}.png` });
}

test('rests, drags, cuts and undoes on WebGL2', async ({ page }) => {
  const app = await open(page);
  expect(await page.evaluate(() => [window.__fluidFabric!.simulation.kind, window.__fluidFabric!.simulation.outputs.tier]))
    .toEqual(['cpu', 'lite']);
  await expect(page.locator('[role=radio][data-value=pour]')).toHaveAttribute('aria-checked', 'true');
  await measure(page);
  await advance(page, 60);
  const rest = await measure(page);
  expect(rest.moved, 'movement at rest').toBeLessThan(0.002);
  await shoot(page, 'lite-rest');

  await drag(page, 'grab', 20, STRAND, TENT);
  await advance(page, 20);
  const pulled = await measure(page);
  expect(pulled.moved).toBeGreaterThan(0.2);
  expect(pulled.torn).toBe(0);
  await shoot(page, 'lite-tent');
  await send(page, 'grab', 'up', TENT);
  await advance(page, 120);
  expect((await measure(page)).moved, 'from rest 2 s after a pull').toBeLessThan(0.01);
  await shoot(page, 'lite-released');

  await drag(page, 'cut', 20, [0.62, 0.12, 0.3], [0.95, 0.06, 0.12]);
  await send(page, 'cut', 'up', [0.95, 0.06, 0.12]);
  await advance(page, 30);
  const cut = await measure(page);
  expect(cut.torn).toBeGreaterThan(2);
  await shoot(page, 'lite-cut');
  await page.keyboard.press('z');
  await advance(page, 120);
  const undone = await measure(page);
  expect(undone.torn).toBe(0);
  expect(undone.moved).toBeLessThan(0.01);

  await drag(page, 'grab', 30, STRAND, [1.7, 0.45, 0.45]);
  await advance(page, 60);
  const torn = await measure(page);
  expect(torn.torn, 'cells torn by a long pull').toBeGreaterThan(0);
  expect(torn.finite).toBe(true);
  await send(page, 'grab', 'up', STRAND);
  await advance(page, 90);
  await shoot(page, 'lite-tear');

  await app.noErrors();
});

test('loads every fabric and every object without a console message', async ({ page }) => {
  test.setTimeout(240_000);
  const app = await open(page);
  for (const fabric of FABRIC_TYPES) {
    await page.evaluate((type) => window.__fluidFabric!.patchSettings({ 'fabric.type': type }), fabric);
    await advance(page, 3);
  }
  for (const kind of [...OBJECTS.slice(1), OBJECTS[0]]) {
    await page.evaluate((value) => window.__fluidFabric!.patchSettings({ 'object.kind': value }), kind);
    await advance(page, 10);
    const { finite, torn } = await measure(page).then(async (first) => {
      await page.evaluate(() => delete (window as unknown as { rest?: Float32Array }).rest);
      return first;
    });
    expect([finite, torn], kind).toEqual([true, 0]);
  }
  await app.noErrors();
});

test('pours each fluid in the default scene without a console message', async ({ page }) => {
  test.setTimeout(240_000);
  const app = await open(page);
  for (const fluid of FLUID_IDS) {
    await page.evaluate((id) => {
      window.__fluidFabric!.simulation.dispatch({ type: 'reset', scope: 'all' });
      window.__fluidFabric!.patchSettings({ 'pour.fluid': id });
    }, fluid);
    await advance(page, 2);
    await pour(page, 180);
    expect(await liveParticles(page), fluid).toBeGreaterThan(300);
    await shoot(page, `lite-pour-${fluid}`);
    await send(page, 'pour', 'up', CROWN);
    await advance(page, 2);
  }
  await app.noErrors();
});

test('pools, stays outside latex and runs into a tear', async ({ page }) => {
  test.setTimeout(240_000);
  const app = await open(page);
  await pour(page, 600);
  await shoot(page, 'lite-pool');

  await send(page, 'pour', 'up', CROWN);
  await page.evaluate(() => {
    window.__fluidFabric!.simulation.dispatch({ type: 'reset', scope: 'all' });
    window.__fluidFabric!.patchSettings({ 'fabric.type': 'latex' });
  });
  await advance(page, 30);
  await pour(page, 180);
  await shoot(page, 'lite-latex');
  await send(page, 'pour', 'up', CROWN);

  await page.evaluate(() => window.__fluidFabric!.simulation.dispatch({ type: 'reset', scope: 'all' }));
  await advance(page, 30);
  await drag(page, 'cut', 20, [-0.12, 0.7, 0.3], [0.34, 0.72, 0.2]);
  await send(page, 'cut', 'up', [0.34, 0.72, 0.2]);
  await advance(page, 30);
  await pour(page, 200);
  await shoot(page, 'lite-into-tear');
  await app.noErrors();
});

test('pours like the WebGPU simulation', async ({ page }) => {
  test.setTimeout(240_000);
  const shots: Buffer[] = [];
  for (const [name, query] of [['gpu', 'backend=webgpu&tier=high'], ['cpu', 'backend=webgl2']] as const) {
    const app = await open(page, query);
    // 6 s of pouring and 4 s of rest.
    await pour(page, 360);
    await send(page, 'pour', 'up', CROWN);
    await advance(page, 240);
    shots.push(await shoot(page, `${name}-pour`));
    await app.noErrors();
  }
  await sideBySide(page, shots, 1, 'lite-vs-gpu');
});

/** Puts the pictures into one, so many rows of two: the first of each pair on the left. */
async function sideBySide(page: Page, shots: readonly Buffer[], rows: number, name: string): Promise<void> {
  const url = await page.evaluate(async ([images, lines]) => {
    const loaded = await Promise.all(images.map(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      return image;
    }));
    const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 360 * lines });
    const context = canvas.getContext('2d')!;
    loaded.forEach((image, i) => context.drawImage(image, (i % 2) * 640, Math.floor(i / 2) * 360, 640, 360));
    return canvas.toDataURL('image/png');
  }, [shots.map((shot) => shot.toString('base64')), rows] as const);
  await writeFile(`${SHOTS}${name}.png`, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
}

test('looks like the WebGPU simulation at rest and in a tent', async ({ page }) => {
  const shots: Buffer[] = [];
  for (const [name, query] of [['gpu', 'backend=webgpu&tier=high'], ['cpu', 'backend=webgl2']] as const) {
    const app = await open(page, query);
    shots.push(await shoot(page, `${name}-rest`));
    await drag(page, 'grab', 20, STRAND, TENT);
    await advance(page, 20);
    shots.push(await shoot(page, `${name}-tent`));
    await app.noErrors();
  }
  // WebGPU High on the left, the fallback on the right: rest above, the tent below.
  const [gpuRest, gpuTent, cpuRest, cpuTent] = shots;
  await sideBySide(page, [gpuRest!, cpuRest!, gpuTent!, cpuTent!], 2, 'fabric-vs-gpu');
});

/** What the maps and the film of the object hold now, a few frames behind the simulation. */
const traces = (page: Page) => page.evaluate(async () => {
  const { simulation } = window.__fluidFabric!;
  const [stain, film, volume] = await Promise.all(
    (['fabric.stainMap', 'fabric.filmMap', 'objectFilm'] as const).map((source) => simulation.readback(source)),
  );
  const total = (map: Float32Array) => map.reduce((sum, value, i) => sum + (i % 4 === 3 ? value : 0), 0);
  return { stain: total(stain!), film: total(film!), object: total(volume!) };
});

test('leaves stains, film and a trace on the object, and wipes them', async ({ page }) => {
  test.setTimeout(300_000);
  // The time that the large texture uploads take on the main thread.
  await page.addInitScript(() => {
    const times: Record<string, number[]> = {};
    Object.assign(window, { uploads: times });
    const context = WebGL2RenderingContext.prototype as unknown as Record<string, (...args: unknown[]) => void>;
    for (const name of ['texSubImage2D', 'texSubImage3D']) {
      const upload = context[name]!;
      context[name] = function (this: unknown, ...args: unknown[]) {
        const before = performance.now();
        upload.apply(this, args);
        const bytes = (args.at(-1) as Partial<ArrayBufferView> | null)?.byteLength ?? 0;
        if (bytes > 100_000) (times[`${name} of ${bytes} bytes`] ??= []).push(performance.now() - before);
      };
    }
  });
  const app = await open(page);
  await page.evaluate(() => window.__fluidFabric!.patchSettings({ 'fabric.type': 'knit', 'tool.radius': 0.25, 'fluid.ink.dryingSpeed': 1 }));
  await advance(page, 3);
  await pour(page, 150);
  await send(page, 'pour', 'up', CROWN);
  await advance(page, 40);
  const wet = await traces(page);
  expect(wet.stain).toBeGreaterThan(0);
  expect(wet.film).toBeGreaterThan(0);
  await shoot(page, 'lite-stain-wet');

  // Until the particles have soaked away, and then the film dries.
  await advance(page, 600);
  const soaked = await traces(page);
  await advance(page, 1800);
  const dry = await traces(page);
  expect(dry.film).toBeLessThan(soaked.film * 0.5);
  expect(dry.stain).toBeGreaterThan(wet.stain);
  await shoot(page, 'lite-stain-dry');

  // A dry stain goes slowly, so the brush passes several times.
  for (const height of [0.66, 0.74, 0.82, 0.7, 0.78]) {
    await drag(page, 'wipe', 20, [-0.2, height, 0.3], [0.4, height, 0.2]);
    await send(page, 'wipe', 'up', [0.4, height, 0.2]);
  }
  await advance(page, 6);
  expect((await traces(page)).film).toBeLessThan(dry.film);
  await shoot(page, 'lite-wiped');

  await page.evaluate(() => {
    window.__fluidFabric!.simulation.dispatch({ type: 'reset', scope: 'all' });
    window.__fluidFabric!.patchSettings({ 'fabric.type': 'fishnet' });
  });
  await advance(page, 8);
  expect(await traces(page)).toEqual({ stain: 0, film: 0, object: 0 });
  await pour(page, 180);
  await send(page, 'pour', 'up', CROWN);
  await advance(page, 120);
  // Without the particles, so that only what they left is seen.
  await page.evaluate(() => window.__fluidFabric!.simulation.dispatch({ type: 'reset', scope: 'fluid' }));
  await advance(page, 8);
  expect((await traces(page)).object).toBeGreaterThan(0);
  await shoot(page, 'lite-film');
  await app.noErrors();

  const uploads = await page.evaluate(() => (window as unknown as { uploads: Record<string, number[]> }).uploads);
  for (const [name, times] of Object.entries(uploads)) {
    times.sort((a, b) => a - b);
    const at = (share: number) => times[Math.floor((times.length - 1) * share)]!.toFixed(2);
    console.log(`${name}: ${times.length} times, median ${at(0.5)} ms, 95th percentile ${at(0.95)} ms, most ${at(1)} ms`);
  }
});
