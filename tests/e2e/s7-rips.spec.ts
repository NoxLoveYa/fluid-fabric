// Part S7c: how the CPU fabric of the WebGL2 fallback rips and cuts, and its rest shapes next to the WebGPU simulation.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { PerspectiveCamera, Vector3 } from 'three';
import type { FabricType, ObjectKind } from '../../src/contracts/settings';
import type { PointerPhase } from '../../src/contracts/simulation';
import type { UiTool } from '../../src/contracts/testHook';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s7c/', import.meta.url));

/** A place on the screen, as fractions of the canvas. */
type Spot = readonly [number, number];
const between = (from: Spot, to: Spot, share: number): { x: number; y: number } =>
  ({ x: from[0] + (to[0] - from[0]) * share, y: from[1] + (to[1] - from[1]) * share });

/** Where the camera that the stage starts with shows a point on the outer right strand of the knot, or off it. */
function outer(share: number): { x: number; y: number } {
  const camera = new PerspectiveCamera(40, 1280 / 720, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const from = new Vector3(0.75, 0.1, 0.2);
  const { x, y } = from.lerp(new Vector3(1.6, 0.4, 0.43), share).project(camera);
  return { x: (x + 1) / 2, y: (1 - y) / 2 };
}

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
  await expect(page.locator('#loading')).toHaveCount(0);
  return async () => expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
}

const advance = (page: Page, frames: number) => page.evaluate((n) => window.__fluidFabric!.advance(n), frames);

/** Zooms all the way in. The front strand of the knot then runs down the middle of the screen. */
async function zoomIn(page: Page): Promise<void> {
  const box = (await page.locator('canvas').first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // One event zooms by at most a fifth or so.
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -400);
  await advance(page, 90);
}

async function pointer(page: Page, tool: UiTool, phase: PointerPhase, at: { x: number; y: number }): Promise<void> {
  await page.evaluate(([t, sample]) => {
    window.__fluidFabric!.setTool(t);
    window.__fluidFabric!.pointer(sample);
  }, [tool, { phase, ...at }] as const);
}

/** Puts the camera `distance` off the largest group of gone cells, looking at it along the fabric's normal there. */
const faceGoneCells = (page: Page, distance: number) => page.evaluate(async (far) => {
  const hook = window.__fluidFabric!;
  const { fabric } = hook.simulation.outputs;
  const { width, height } = (fabric.cellMap as unknown as { image: { width: number; height: number } }).image;
  const [cells, position, normal] = await Promise.all((['fabric.cellMap', 'fabric.position', 'fabric.normal'] as const)
    .map((source) => hook.simulation.readback(source)));
  const gone = [...Array(width * height).keys()].filter((c) => cells![c * 4] === 0).map((c) => {
    const v = (Math.floor(c / width) * (width + 1) + (c % width)) * 4;
    return { at: [0, 1, 2].map((k) => position![v + k]!), out: [0, 1, 2].map((k) => normal![v + k]!) };
  });
  // Cells gone in several places have their middle in empty air.
  const near = (of: (typeof gone)[number]) => gone.filter(({ at }) => Math.hypot(...at.map((p, k) => p - of.at[k]!)) < 0.25);
  const group = gone.map(near).reduce((best, next) => (next.length > best.length ? next : best));
  const mean = (key: 'at' | 'out') => [0, 1, 2].map((k) => group.reduce((sum, cell) => sum + cell[key][k]!, 0) / group.length);
  const middle = mean('at') as [number, number, number];
  const out = mean('out');
  const long = Math.hypot(...out);
  hook.setCamera(middle.map((p, k) => p + (out[k]! / long) * far) as [number, number, number], middle);
}, distance);

const tornCells = (page: Page) => page.evaluate(async () => {
  const cells = await window.__fluidFabric!.simulation.readback('fabric.cellMap');
  let torn = 0;
  for (let i = 0; i < cells.length; i += 4) torn += cells[i] === 0 ? 1 : 0;
  return torn;
});

/** The whole app, with the interface. */
async function shoot(page: Page, name: string): Promise<Buffer> {
  await mkdir(SHOTS, { recursive: true });
  return page.screenshot({ path: `${SHOTS}${name}.png` });
}

for (const [type, name] of [['nylon', 'lite-ladder'], ['fishnet', 'lite-rip-net'], ['knit', 'lite-rip-knit']] as const) {
  test(`rips ${type}`, async ({ page }) => {
    const noErrors = await open(page);
    await page.evaluate((value: FabricType) => window.__fluidFabric!.patchSettings({ 'fabric.type': value }), type);
    await pointer(page, 'grab', 'down', outer(0));
    await advance(page, 1);
    for (let i = 1; i <= 30; i++) {
      await pointer(page, 'grab', 'move', outer(i / 30));
      await advance(page, 1);
    }
    await advance(page, 60);
    await shoot(page, `${name}-held`);
    await pointer(page, 'grab', 'up', outer(1));
    await advance(page, 120);
    await faceGoneCells(page, type === 'knit' ? 1.2 : 0.9);
    await advance(page, 2);
    await shoot(page, name);
    const torn = await tornCells(page);
    console.log(name, torn);
    expect(torn).toBeGreaterThan(0);
    await noErrors();
  });
}

test('cuts latex, and the cut opens over time', async ({ page }) => {
  const noErrors = await open(page);
  await page.evaluate(() => window.__fluidFabric!.patchSettings({ 'fabric.type': 'latex' }));
  await zoomIn(page);
  const [from, to]: Spot[] = [[0.59, 0.56], [0.69, 0.63]];
  await pointer(page, 'cut', 'down', between(from!, to!, 0));
  await advance(page, 1);
  for (let i = 1; i <= 6; i++) {
    await pointer(page, 'cut', i === 6 ? 'up' : 'move', between(from!, to!, i / 6));
    await advance(page, 1);
  }
  await shoot(page, 'lite-cut-1');
  await advance(page, 14);
  await shoot(page, 'lite-cut-2');
  await advance(page, 60);
  await shoot(page, 'lite-cut-3');
  expect(await tornCells(page)).toBeGreaterThan(2);
  await noErrors();
});

test('rests on the sleeve objects like the WebGPU simulation', async ({ page }) => {
  test.setTimeout(240_000);
  const kinds: ObjectKind[] = ['sphere', 'vase', 'balloonDog', 'statue'];
  const shots: string[] = [];
  for (const query of ['backend=webgpu&tier=high', 'backend=webgl2']) {
    const noErrors = await open(page, query);
    for (const kind of kinds) {
      await page.evaluate((value) => window.__fluidFabric!.patchSettings({ 'object.kind': value }), kind);
      await advance(page, 120);
      shots.push((await page.screenshot()).toString('base64'));
    }
    await noErrors();
  }
  // WebGPU High above, the fallback below: the middle of each picture, where the object is.
  const url = await page.evaluate(async (images) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1600, height: 874 });
    const context = canvas.getContext('2d')!;
    for (const [i, data] of images.entries()) {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      context.drawImage(image, 370, 0, 540, 590, (i % 4) * 400, Math.floor(i / 4) * 437, 400, 437);
    }
    return canvas.toDataURL('image/png');
  }, shots);
  await mkdir(SHOTS, { recursive: true });
  await writeFile(`${SHOTS}lite-objects-vs-gpu.png`, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
});
