// Part S8d: what has to hold over a long session.

import { expect, test } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { trackGpu } from './s8d-resources';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

test('the fabric and the fluid share one distance field, also after a change of object and of tier', async ({ page }) => {
  const errors = collectErrors(page);
  await trackGpu(page);
  await page.goto(`${server.url}?test=1`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  const fields = () =>
    page.evaluate(() => window.__gpu!.list().filter(({ label }) => /sdf/i.test(label)).map(({ shape }) => shape));
  const change = (patch: Record<string, string>) =>
    page.evaluate(async (patch) => {
      const app = window.__fluidFabric!;
      await app.ready;
      app.patchSettings(patch);
      await app.advance(2);
    }, patch);
  await change({ 'quality.tier': 'high' });
  expect(await fields()).toEqual(['rgba16float 3d 128x128x128']);
  await change({ 'object.kind': 'sphere' });
  expect(await fields()).toEqual(['rgba16float 3d 128x128x128']);
  await change({ 'quality.tier': 'medium' });
  expect(await fields()).toEqual(['rgba16float 3d 96x96x96']);
  expect(errors).toEqual([]);
});
