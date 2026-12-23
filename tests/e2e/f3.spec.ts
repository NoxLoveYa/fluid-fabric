import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';
import { FLUID_IDS, type SettingsPatch, type TierId } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import type { SceneName } from './f3/harness';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SHOTS = join(ROOT, 'artifacts/shots/f3');
const HARNESS = 'tests/e2e/f3/harness.html';

let url: string;
let server: PreviewServer;
let outDir: string;
test.beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-f3-'));
  await build({
    root: ROOT, configFile: false, logLevel: 'error',
    build: { outDir, emptyOutDir: true, target: 'esnext', rollupOptions: { input: join(ROOT, HARNESS) } },
  });
  server = await preview({ root: ROOT, configFile: false, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1' } });
  const address = server.httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('preview server has no port');
  url = `http://127.0.0.1:${address.port}/${HARNESS}`;
});
test.afterAll(async () => {
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
});

type Place = readonly [number, number, number];

async function open(page: Page, backend: 'webgpu' | 'webgl2') {
  const errors = collectErrors(page);
  await page.goto(`${url}?backend=${backend}`);
  await page.waitForFunction(() => window.fluidChecks !== undefined);
  const found = await page.evaluate(() => {
    const { backend, adapter } = window.__fluidFabric!;
    return { backend, isFallback: adapter.isFallback };
  });
  expect(found.backend).toBe(backend);
  if (backend === 'webgpu') expect(found.isFallback, 'software adapter').toBe(false);
  return {
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    },
  };
}

const patch = (page: Page, settings: SettingsPatch) => page.evaluate((s) => window.__fluidFabric!.patchSettings(s), settings);
const advance = (page: Page, frames: number) => page.evaluate((count) => window.__fluidFabric!.advance(count), frames);
const look = (page: Page, position: Place, target: Place) =>
  page.evaluate(([p, t]) => window.__fluidFabric!.setCamera(p!, t!), [position, target] as const);
const show = (page: Page, scene: SceneName, fluid = 0, tier: TierId = 'high') =>
  page.evaluate(([s, f, t]) => window.fluidChecks!.show(s, f, t), [scene, fluid, tier] as const);

async function shoot(page: Page, name: string): Promise<Buffer> {
  const data = await page.evaluate(() => window.__fluidFabric!.capture());
  const png = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `${name}.png`), png);
  return png;
}

/** The top of the object, where the fluid lands. */
const POUR: readonly [Place, Place] = [[0.12, 1.12, 1.05], [-0.16, 0.8, 0]];

test.describe('shots', () => {
  FLUID_IDS.forEach((id, i) => {
    test(`fluid-${id}`, async ({ page }) => {
      const { noErrors } = await open(page, 'webgpu');
      await show(page, id === 'glue' ? 'string' : 'pour', i);
      await look(page, ...POUR);
      await advance(page, 3);
      await shoot(page, `fluid-${id}`);
      await noErrors();
    });
  });
});

test.describe('hero', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });
  test('hero', async ({ page }) => {
    const { noErrors } = await open(page, 'webgpu');
    await show(page, 'pour');
    await advance(page, 3);
    await shoot(page, 'hero');
    await noErrors();
  });
});
