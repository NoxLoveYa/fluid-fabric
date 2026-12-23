// Part F7a: the first seconds of a new visitor, and the pictures of the presets, on the production build.

import { expect, test, type Page } from '@playwright/test';
import { PRESETS } from '../../src/app/presets';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(() => server?.close());

/** Pixels of the violet ink in the middle of the picture, clear of the interface. */
async function violet(page: Page): Promise<number> {
  const image = (await page.screenshot({ clip: { x: 380, y: 60, width: 520, height: 560 } })).toString('base64');
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    const { data: rgba } = pen.getImageData(0, 0, bitmap.width, bitmap.height);
    let count = 0;
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 2]! > 90 && rgba[i + 2]! > 1.6 * rgba[i]!) count++;
    return count;
  }, image);
}

test('the app pours once by itself for a new visitor, and the hint stays', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectErrors(page);
  await page.goto(server.url);
  await page.waitForSelector('html[data-ready]', { timeout: 60_000 });
  await expect.poll(() => violet(page), { timeout: 40_000 }).toBeGreaterThan(3000);
  await expect(page.locator('.hint')).not.toHaveClass(/gone/);
  expect(errors).toEqual([]);
});

test('nobody else gets that pour: a visitor who has poured before, or who wants less motion', async ({ browser }) => {
  test.setTimeout(120_000);
  for (const visitor of ['returning', 'still'] as const) {
    const context = await browser.newContext({ reducedMotion: visitor === 'still' ? 'reduce' : 'no-preference' });
    if (visitor === 'returning') await context.addInitScript(() => localStorage.setItem('fluid-fabric.poured.v1', '1'));
    const page = await context.newPage();
    await page.goto(server.url);
    await page.waitForSelector('html[data-ready]', { timeout: 60_000 });
    // Nothing happens, so there is no event to wait for: this is longer than the wait and the pour together.
    const until = Date.now() + 7000;
    while (Date.now() < until) expect(await violet(page), visitor).toBeLessThan(300);
    await context.close();
  }
});

test('every preset in the library shows its picture', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(server.url);
  await page.waitForSelector('html[data-ready]', { timeout: 60_000 });
  await page.getByRole('button', { name: /^Looks/ }).first().click();
  for (const { id } of PRESETS) {
    const picture = page.locator(`[data-look="${id}"] img`);
    await picture.scrollIntoViewIfNeeded();
    await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth), { message: id }).toBe(320);
  }
});

test('tips and panels keep clear of each other, and a message that is over leaves no text', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.addInitScript(() => localStorage.setItem('fluid-fabric.poured.v1', '1'));
  await page.goto(server.url);
  await page.waitForSelector('html[data-ready]', { timeout: 60_000 });
  const looks = page.locator('.library-bar button[aria-expanded]');
  await looks.click();
  await expect(looks).toHaveAttribute('aria-expanded', 'true');
  await expect(looks.locator('.tip')).toBeHidden();
  const dock = (await page.locator('.dock').boundingBox())!;
  for (const name of ['.looks-panel', '.panel']) {
    const panel = (await page.locator(name).first().boundingBox())!;
    const beside = panel.x + panel.width + 8 <= dock.x || dock.x + dock.width + 8 <= panel.x;
    expect(beside || panel.y + panel.height + 8 <= dock.y, name).toBe(true);
  }
  // A preset is a slow task, and the message of loading has to end with it.
  await page.locator('[data-look="tide-pool"]').first().click();
  await expect.poll(() => page.locator('#notice').evaluate((notice) => (notice as HTMLElement).hidden && notice.textContent), { timeout: 60_000 }).toBe('');
  await page.close();
});
