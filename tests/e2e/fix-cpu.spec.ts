// Models that the user opens, in the browser: they are read in a worker, a model of many parts is wrapped in seconds,
// and the reason why a file is refused still reaches the message.

import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { box, glb, type GlbMesh } from '../unit/s1/testFiles';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

async function open(page: Page) {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&backend=webgl2`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);
  await expect(page.locator('#loading')).toHaveCount(0);
  return async () => expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
}

async function choose(page: Page, name: string, bytes: ArrayBuffer): Promise<void> {
  if (!(await page.locator('.panel.open').count())) await page.locator('.toolbar .settings').click();
  await page.locator('[data-group="object"] summary').click();
  await page.getByRole('button', { name: 'Import a model' }).click();
  await page.getByLabel('Choose a model').setInputFiles({ name, mimeType: 'model/gltf-binary', buffer: Buffer.from(bytes) });
}

test('a model of over a thousand parts is read in a worker and wrapped', async ({ page }) => {
  const expectNoErrors = await open(page);
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const boxes = Array.from({ length: 1200 }, (_, n): GlbMesh => ({
    ...box(0.3, 0.3, 0.3), translation: [n % 12, Math.floor(n / 12) % 10, Math.floor(n / 120)],
  }));
  await choose(page, 'boxes.glb', glb(boxes));
  // Before the fix this took minutes; the limits leave room for a slow machine.
  await page.getByRole('button', { name: 'Import', exact: true }).click({ timeout: 25_000 });
  await expect.poll(() => page.evaluate(() => window.__fluidFabric!.getSettings()['object.kind']), { timeout: 25_000 })
    .toBe('upload');
  await page.evaluate(() => window.__fluidFabric!.advance(5));
  expect(workers.filter((url) => url.includes('upload.worker'))).toHaveLength(1);
  await expectNoErrors();
});

test('a damaged model is refused with its reason', async ({ page }) => {
  await open(page);
  await choose(page, 'broken.glb', new TextEncoder().encode('not a model at all, only text').buffer);
  await expect(page.getByRole('dialog')).toContainText('This model could not be read');
  expect(await page.evaluate(() => window.__fluidFabric!.getSettings()['object.kind'])).toBe('knot');
});
