// How the simulation feels, in the whole app: scripted with advance() in simulated time.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s8/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

async function open(page: Page): Promise<() => void> {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&tier=high`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(async () => {
    await window.__fluidFabric!.ready;
    await window.__fluidFabric!.advance(120);
  });
  return () => expect(errors).toEqual([]);
}

test('a rip leaves a hole on the side that faces the camera, and the rest of the net goes home', async ({ page }) => {
  const noErrors = await open(page);
  const found = await page.evaluate(async () => {
    const app = window.__fluidFabric!;
    const before = await app.simulation.readback('fabric.position');
    const at = async (phase: 'down' | 'move' | 'up', x: number, y: number) => {
      app.setTool('grab');
      app.pointer({ phase, x: x / 1280, y: y / 720 });
      await app.advance(phase === 'move' ? 1 : 10);
    };
    // A pull of 1.5 s on the front of the top strand, up and to the right.
    await at('down', 690, 265);
    for (let i = 1; i <= 90; i++) await at('move', 690 + (530 * i) / 90, 265 - (225 * i) / 90);
    await app.advance(45);
    await at('up', 1220, 40);
    await app.advance(180);
    const [position, normal] = [await app.simulation.readback('fabric.position'), await app.simulation.readback('fabric.normal')];
    const eye = [0.7, 0.9, 2.9];
    let torn = 0, facing = 0, moved = 0;
    for (let r = 0; r < normal.length; r += 4) {
      // The fourth number of a normal is the damage: 1 next to a broken thread.
      if (normal[r + 3]! > 0.99) {
        torn++;
        if (normal[r]! * eye[0]! + normal[r + 1]! * eye[1]! + normal[r + 2]! * eye[2]! > 0) facing++;
      } else if (Math.hypot(position[r]! - before[r]!, position[r + 1]! - before[r + 1]!, position[r + 2]! - before[r + 2]!) > 0.05) {
        moved++;
      }
    }
    return { torn, facing: facing / Math.max(1, torn), moved: moved / (normal.length / 4) };
  });
  console.log('rip', JSON.stringify(found));
  expect(found.torn, 'vertices next to a broken thread').toBeGreaterThan(20);
  expect(found.facing, 'share of them on the side of the camera').toBeGreaterThan(0.5);
  expect(found.moved, 'share of the whole cloth that did not go home').toBeLessThan(0.03);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}rip-released.png` });
  noErrors();
});
