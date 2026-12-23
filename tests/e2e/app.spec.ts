// The whole app with the real simulation, without any stand-in: what a visitor sees.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { encodeLink } from '../../src/app/share';
import { defaultSettings } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/app/', import.meta.url));
const PULL_SHOTS = fileURLToPath(new URL('../../artifacts/shots/s4/', import.meta.url));
const TEAR_SHOTS = fileURLToPath(new URL('../../artifacts/shots/s6/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

// These tests compare a scene without fluid, and the app pours by itself for a visitor who has never poured. See f7.spec.ts.
test.beforeEach(({ page }) => page.addInitScript(() => localStorage.setItem('fluid-fabric.poured.v1', '1')));

/** Pixels of the violet default ink in the middle of the picture, clear of the interface. */
async function violet(page: Page): Promise<number> {
  const clip = { x: 380, y: 60, width: 520, height: 600 };
  const image = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data: rgba } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let count = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 2]! > 90 && rgba[i + 2]! > 1.6 * rgba[i]!) count++;
    }
    return count;
  }, image);
}

/** The share of pixels that differ clearly between two pictures of one size: a dark thread on a light ground, not noise. */
async function changed(page: Page, first: Buffer, second: Buffer): Promise<number> {
  return page.evaluate(async (images) => {
    const [a, b] = await Promise.all(images.map(async (data) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    }));
    let differing = 0;
    for (let i = 0; i < a!.length; i += 4) {
      if (Math.abs(a![i]! - b![i]!) + Math.abs(a![i + 1]! - b![i + 1]!) + Math.abs(a![i + 2]! - b![i + 2]!) > 90) differing++;
    }
    return differing / (a!.length / 4);
  }, [first.toString('base64'), second.toString('base64')]);
}

for (const style of ['realistic', 'toon'] as const) test(`a pour with the mouse shows ink, ${style}`, async ({ page }) => {
  const errors = collectErrors(page);
  const link = await encodeLink({ ...defaultSettings(), 'style.mode': style });
  await page.goto(`${server.url}?tier=high${link}`);
  await expect.poll(() => violet(page), { timeout: 20_000 }).toBeLessThan(50);
  await page.waitForTimeout(3000);
  await page.mouse.move(690, 250);
  await page.mouse.down();
  await expect(page.locator('#scene')).toBeFocused();
  // The frame around the scene is for the keyboard only.
  expect(await page.locator('#scene').evaluate((scene) => scene.matches(':focus-visible'))).toBe(false);
  await page.waitForTimeout(3500);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}pour-${style}.png` });
  expect(await violet(page)).toBeGreaterThan(3000);
  await page.mouse.up();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${SHOTS}after-${style}.png` });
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
  await mkdir(PULL_SHOTS, { recursive: true });
  await page.screenshot({ path: `${PULL_SHOTS}app-pour.png` });
  await page.mouse.up();
  await page.waitForTimeout(500);
  expect(await violet(page), 'the fabric is wet').toBeGreaterThan(1000);
  // A spot above the ink, which only the raised net can change: the rest of that picture stands still.
  const above = { x: 665, y: 135, width: 50, height: 30 };
  const still = await page.screenshot({ clip: above });
  // The second tool grabs.
  await page.keyboard.press('2');
  await page.mouse.move(690, 265);
  await page.mouse.down();
  await page.mouse.move(690, 90, { steps: 20 });
  await expect.poll(async () => changed(page, still, await page.screenshot({ clip: above })), 'the net rises')
    .toBeGreaterThan(0.1);
  await page.screenshot({ path: `${PULL_SHOTS}app-pull.png` });
  expect(await violet(page), 'ink is still there').toBeGreaterThan(1000);
  await page.mouse.up();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${PULL_SHOTS}app-released.png` });
  expect(errors).toEqual([]);
});

/** Share of the band that tells a hole from a whole net. A mended net measures under 0.003 of it once it lies still. */
const SEEN = 0.01;

test('the net rips under the mouse, and one click on Undo mends it', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?tier=high`);
  await expect.poll(() => violet(page), { timeout: 20_000 }).toBeLessThan(50);
  await page.waitForTimeout(3000);
  // The band that this drag rips in: a whole net looks the same there after it is let go and mended.
  const middle = { x: 650, y: 240, width: 300, height: 120 };
  const whole = await page.screenshot({ clip: middle });
  const undo = page.getByRole('button', { name: /Undo/ });
  await expect(undo).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('2');
  await page.mouse.move(690, 265);
  await page.mouse.down();
  // The pinch is found a few frames later, and the pointer is paced like a hand after that: a flick rips otherwise.
  await page.waitForTimeout(500);
  for (const [x, y] of [[800, 215], [900, 170], [1000, 125], [1100, 80], [1220, 40]] as const) {
    await page.mouse.move(x, y, { steps: 10 });
    await page.waitForTimeout(250);
  }
  await expect(undo).toHaveAttribute('aria-disabled', 'false', { timeout: 10_000 });
  await page.waitForTimeout(1200);
  await mkdir(TEAR_SHOTS, { recursive: true });
  await page.screenshot({ path: `${TEAR_SHOTS}app-tear.png` });
  await page.mouse.up();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${TEAR_SHOTS}app-tear-released.png` });
  expect(await changed(page, whole, await page.screenshot({ clip: middle })), 'the hole stays').toBeGreaterThan(SEEN);
  await undo.click();
  await expect(undo).toHaveAttribute('aria-disabled', 'true');
  await expect.poll(async () => changed(page, whole, await page.screenshot({ clip: middle })), { message: 'the net is whole', timeout: 10_000 })
    .toBeLessThan(SEEN);
  expect(errors).toEqual([]);
});
