// What a published copy must have: the way to the source and to the licences, at the end of the settings.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/release/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  // A sub-folder, as on GitHub Pages.
  server = await startProductionServer('/fluid-fabric/');
  await mkdir(SHOTS, { recursive: true });
});
test.afterAll(async () => {
  await server?.close();
});

for (const [width, height] of [[1280, 720], [360, 740]] as const) test(`the settings end with the source and the licences, ${width} wide`, async ({ page }) => {
  const errors = collectErrors(page);
  await page.setViewportSize({ width, height });
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const line = page.locator('#panel .about');
  await line.scrollIntoViewIfNeeded();
  await expect(line).toHaveText('Source code \u00b7 Licences: GPL-3.0, three.js, others, font');

  // One line, inside the window.
  const boxes = await line.locator('a').evaluateAll((links) => links.map((link) => link.getBoundingClientRect().toJSON() as DOMRect));
  expect(new Set(boxes.map((box) => Math.round(box.top))).size).toBe(1);
  expect(Math.min(...boxes.map((box) => box.left))).toBeGreaterThanOrEqual(0);
  expect(Math.max(...boxes.map((box) => box.right))).toBeLessThanOrEqual(width);
  // The panel slides in.
  await page.locator('#panel').evaluate((panel) => Promise.all(panel.getAnimations().map((animation) => animation.finished)));
  await page.screenshot({ path: `${SHOTS}panel-${width}.png` });

  const source = line.getByRole('link', { name: 'Source code' });
  await expect(source).toHaveAttribute('href', 'https://github.com/NoxLoveYa/fluid-fabric');
  for (const link of await line.getByRole('link').all()) await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  // By keyboard, from the last section on.
  await page.locator('#panel summary').last().focus();
  await page.keyboard.press('Tab');
  await expect(source).toBeFocused();

  // A missing file would answer with the app itself, so the text is what counts.
  for (const [name, text] of [
    ['GPL-3.0', 'GNU GENERAL PUBLIC LICENSE'], ['three.js', 'three.js authors'], ['others', 'three-mesh-bvh'], ['font', 'SIL OPEN FONT LICENSE'],
  ] as const) {
    await page.keyboard.press('Tab');
    const link = line.getByRole('link', { name });
    await expect(link).toBeFocused();
    const address = await link.evaluate((element: HTMLAnchorElement) => element.href);
    expect(address.startsWith(server.url), address).toBe(true);
    expect(await (await page.request.get(address)).text(), address).toContain(text);
  }
  expect(errors).toEqual([]);
});
