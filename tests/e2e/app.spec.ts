// The whole app with the real simulation, without any stand-in: what a visitor sees.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { encodeLink } from '../../src/app/share';
import { defaultSettings } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/app/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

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
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 2]! > 90 && rgba[i + 2]! > 1.6 * rgba[i]!) count++;
    return count;
  }, image);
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
