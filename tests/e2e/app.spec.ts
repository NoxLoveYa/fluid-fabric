// The whole app with the real simulation, without any stand-in: what a visitor sees.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/app/', import.meta.url));
const PULL_SHOTS = fileURLToPath(new URL('../../artifacts/shots/s4/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

/** Pixels of the violet default ink in the middle of the picture, clear of the interface. */
async function violet(page: Page): Promise<number> {
  return (await inkOnScreen(page)).count;
}

/** How many those pixels are, and how far down the picture they lie on average. */
async function inkOnScreen(page: Page): Promise<{ count: number; y: number }> {
  const clip = { x: 380, y: 60, width: 520, height: 600 };
  const image = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data: rgba } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let count = 0;
    let rows = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 2]! > 90 && rgba[i + 2]! > 1.6 * rgba[i]!) {
        count++;
        rows += Math.floor(i / 4 / bitmap.width);
      }
    }
    return { count, y: rows / Math.max(1, count) };
  }, image);
}

test('a pour with the mouse shows ink', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?tier=high`);
  await expect.poll(() => violet(page), { timeout: 20_000 }).toBeLessThan(50);
  await page.waitForTimeout(3000);
  await page.mouse.move(690, 250);
  await page.mouse.down();
  await expect(page.locator('#scene')).toBeFocused();
  // The frame around the scene is for the keyboard only.
  expect(await page.locator('#scene').evaluate((scene) => scene.matches(':focus-visible'))).toBe(false);
  await page.waitForTimeout(3500);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}pour.png` });
  expect(await violet(page)).toBeGreaterThan(3000);
  await page.mouse.up();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${SHOTS}after.png` });
  expect(errors).toEqual([]);
});

test('the wet fabric can be pulled', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?tier=high`);
  await expect.poll(() => violet(page), { timeout: 20_000 }).toBeLessThan(50);
  await page.waitForTimeout(3000);
  await page.mouse.move(690, 250);
  await page.mouse.down();
  await page.waitForTimeout(2500);
  await page.mouse.up();
  await page.waitForTimeout(500);
  const before = await inkOnScreen(page);
  expect(before.count).toBeGreaterThan(1000);
  // The second tool grabs. A pull upwards takes the ink with it, against its fall.
  await page.keyboard.press('2');
  await page.mouse.move(690, 265);
  await page.mouse.down();
  await page.mouse.move(690, 90, { steps: 20 });
  await mkdir(PULL_SHOTS, { recursive: true });
  await expect.poll(async () => before.y - (await inkOnScreen(page)).y).toBeGreaterThan(20);
  await page.screenshot({ path: `${PULL_SHOTS}app-pour.png` });
  expect(await violet(page), 'ink is still there').toBeGreaterThan(1000);
  await page.mouse.up();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${PULL_SHOTS}app-released.png` });
  expect(errors).toEqual([]);
});
