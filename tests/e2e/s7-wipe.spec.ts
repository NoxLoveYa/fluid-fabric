// Part S7h: the wipe tool of the WebGPU simulation takes the trace on the object away too, as the CPU one does.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { PerspectiveCamera, Vector3 } from 'three';
import type { PointerPhase } from '../../src/contracts/simulation';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s7/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

/** Where the camera that the stage starts with shows a point of the scene, as fractions of the canvas. */
function onScreen(x: number, y: number, z: number): { x: number; y: number } {
  const camera = new PerspectiveCamera(40, 1280 / 720, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const at = new Vector3(x, y, z).project(camera);
  return { x: (at.x + 1) / 2, y: (1 - at.y) / 2 };
}

const advance = (page: Page, frames: number) => page.evaluate((n) => window.__fluidFabric!.advance(n), frames);
const send = (page: Page, phase: PointerPhase, at: { x: number; y: number }) =>
  page.evaluate((sample) => window.__fluidFabric!.pointer(sample), { phase, ...at });

/** The sum of the amounts in the film volume of the object. */
const onObject = (page: Page) => page.evaluate(async () => {
  const volume = await window.__fluidFabric!.simulation.readback('objectFilm');
  let sum = 0;
  for (let i = 3; i < volume.length; i += 4) sum += volume[i]!;
  return sum;
});

test('wipes the trace on the object', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&backend=webgpu&tier=high`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);
  await expect(page.locator('#loading')).toHaveCount(0);
  await mkdir(SHOTS, { recursive: true });
  await advance(page, 3);

  const crown = onScreen(0.1, 0.72, 0.2);
  await page.evaluate(() => window.__fluidFabric!.setTool('pour'));
  await send(page, 'down', crown);
  await advance(page, 300);
  await send(page, 'up', crown);
  await advance(page, 60);
  // Without the particles, so that only what they left is seen.
  await page.evaluate(() => window.__fluidFabric!.simulation.dispatch({ type: 'reset', scope: 'fluid' }));
  await advance(page, 30);
  const wet = await onObject(page);
  expect(wet, 'a trace on the object').toBeGreaterThan(0);
  await advance(page, 180);
  const dried = await onObject(page);
  expect(dried, 'it stays by itself').toBeGreaterThan(0.9 * wet);
  await page.screenshot({ path: `${SHOTS}gpu-wipe-before.png` });

  await page.evaluate(() => {
    window.__fluidFabric!.patchSettings({ 'tool.radius': 0.25 });
    window.__fluidFabric!.setTool('wipe');
  });
  // Flicks across the object: the pointer is at one side in one frame and at the other in the next.
  for (const height of [0.8, 0.55, 0.3, 0.05]) {
    await send(page, 'down', onScreen(-1.3, height, 0.3));
    await advance(page, 2);
    for (let flick = 1; flick <= 6; flick++) {
      await send(page, 'move', onScreen(flick % 2 ? 1.3 : -1.3, height, 0.3));
      await advance(page, 1);
    }
    await send(page, 'up', onScreen(-1.3, height, 0.3));
  }
  await advance(page, 30);
  expect(await onObject(page), 'the brush took it away').toBeLessThan(0.5 * dried);
  await page.screenshot({ path: `${SHOTS}gpu-wipe-after.png` });
  expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
});
