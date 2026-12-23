// The fabric on both backends, drawn on the page in tests/e2e/f2/ with the stub simulation.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';
import { FABRIC_TYPES, type FabricType, type SettingsPatch } from '../../src/contracts/settings';
import type { UiTool } from '../../src/contracts/testHook';
import { collectErrors } from '../helpers/errors';
import type {} from './f2/harness';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SHOTS = join(ROOT, 'artifacts/shots/f2');
const HARNESS = 'tests/e2e/f2/harness.html';

let url: string;
let server: PreviewServer;
let outDir: string;
test.beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-f2-'));
  await build({
    root: ROOT, configFile: false, logLevel: 'warn',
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

type Backend = 'webgpu' | 'webgl2';
type Point = readonly [number, number];
type Place = readonly [number, number, number];

async function open(page: Page, backend: Backend) {
  const errors = collectErrors(page);
  await page.goto(`${url}?backend=${backend}`);
  await page.waitForFunction(() => window.fabricChecks !== undefined);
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
const setType = (page: Page, type: FabricType) => page.evaluate((t) => window.fabricChecks!.setType(t), type);
const advance = (page: Page, frames: number) => page.evaluate((count) => window.__fluidFabric!.advance(count), frames);
const look = (page: Page, position: Place, target: Place) =>
  page.evaluate(([p, t]) => window.__fluidFabric!.setCamera(p!, t!), [position, target] as const);

/** Moves the pointer along the points. It stays down when `hold` is set. */
async function drag(page: Page, tool: UiTool, points: readonly Point[], frames = 30, hold = false): Promise<void> {
  await page.evaluate(async ({ tool, points, frames, hold }) => {
    const hook = window.__fluidFabric!;
    hook.setTool(tool);
    for (let i = 0; i <= frames; i++) {
      const along = (i / frames) * (points.length - 1);
      const k = Math.min(points.length - 2, Math.floor(along));
      const [a, b] = [points[k]!, points[k + 1]!];
      const [x, y] = [a[0] + (b[0] - a[0]) * (along - k), a[1] + (b[1] - a[1]) * (along - k)];
      hook.pointer({ phase: i === 0 ? 'down' : i === frames && !hold ? 'up' : 'move', x, y });
      await hook.advance(1);
    }
    await hook.advance(20);
  }, { tool, points, frames, hold });
}

async function shoot(page: Page, name: string): Promise<Buffer> {
  const data = await page.evaluate(() => window.__fluidFabric!.capture());
  const png = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `${name}.png`), png);
  return png;
}

for (const backend of ['webgpu', 'webgl2'] as const) {
  test.describe(backend, () => {
    test.setTimeout(120_000);

    test('follows the contract of the weave', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      for (const type of FABRIC_TYPES) {
        const off = await page.evaluate((t) => window.fabricChecks!.compareWeave(t), type);
        expect.soft(off, type).toBeLessThan(1 / 255);
      }
      await noErrors();
    });

    test('keeps its brightness from near to far, without flicker', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      for (const type of FABRIC_TYPES) {
        const [near, middle, far] = await page.evaluate(async (t) => {
          const { brightness } = window.fabricChecks!;
          return [await brightness(t, 1.4), await brightness(t, 5), await brightness(t, 24)];
        }, type) as [number, number, number];
        const flicker = await page.evaluate((t) => window.fabricChecks!.flicker(t, 5), type);
        console.log(`${backend} ${type}: brightness ${[near, middle, far].map((b) => b.toFixed(4)).join(' ')}, flicker ${(flicker * 100).toFixed(2)}%`);
        if (type === 'fishnet') {
          for (const value of [middle, far]) expect.soft(Math.abs(value / near - 1), 'brightness').toBeLessThan(0.05);
        }
        expect.soft(flicker, `${type} flickers`).toBeLessThan(0.03);
      }
      await noErrors();
    });

    test('gets sheerer where it is stretched', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      for (const type of FABRIC_TYPES) {
        const [rest, tip] = await page.evaluate(async (t) => {
          const { alpha } = window.fabricChecks!;
          return [await alpha(t, 1), await alpha(t, 2.2)];
        }, type) as [number, number];
        console.log(`${backend} ${type}: opacity ${rest.toFixed(3)} at rest, ${tip.toFixed(3)} at the tip`);
        if (type === 'latex') expect.soft(tip).toBeCloseTo(1, 2);
        else expect.soft(tip, type).toBeLessThan(rest * 0.9);
      }
      await noErrors();
    });

    test('draws every type, decal and tear on an opaque canvas, and frees what it made', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      await page.evaluate(() => window.fabricChecks!.setDecal());
      await drag(page, 'cut', [[0.3, 0.4], [0.4, 0.42]], 8);
      const counts: unknown[] = [];
      for (let round = 0; round < 4; round++) {
        for (const type of FABRIC_TYPES) {
          await setType(page, type);
          await patch(page, { 'decal.fabric.pattern': round % 2 ? 'image' : 'none' });
          await advance(page, 1);
          expect.soft(await page.evaluate(() => window.fabricChecks!.translucentPixels()), type).toBe(0);
        }
        await page.evaluate(() => window.fabricChecks!.reload());
        await advance(page, 1);
        counts.push(await page.evaluate(() => window.fabricChecks!.counts()));
      }
      expect(counts[3]).toEqual(counts[1]);
      await noErrors();
    });
  });
}

const CLOSE: readonly [Place, Place] = [[0.12, 0.62, 1.12], [0.16, 0.2, 0.18]];
/** The defaults of the app, with each fabric in a colour that suits it. */
const COLORS: Partial<Record<FabricType, SettingsPatch>> = { lace: { 'fabric.color': '#14121a' } };

test.describe('shots', () => {
  for (const type of FABRIC_TYPES) {
    test(`fabric-${type}`, async ({ page }) => {
      const { noErrors } = await open(page, 'webgpu');
      await setType(page, type);
      await patch(page, COLORS[type] ?? {});
      await advance(page, 2);
      await shoot(page, `fabric-${type}`);
      await look(page, ...CLOSE);
      await shoot(page, `fabric-${type}-close`);
      await noErrors();
    });
  }

  test('fabric-decal', async ({ page }) => {
    const { noErrors } = await open(page, 'webgpu');
    await setType(page, 'knit');
    await page.evaluate(() => window.fabricChecks!.setDecal());
    await patch(page, { 'fabric.color': '#e8dfd0', 'decal.fabric.u': 0.5, 'decal.fabric.v': 0.1 });
    await look(page, ...CLOSE);
    expect(await page.evaluate(() => window.fabricChecks!.printedPixels())).toBeLessThan(50);
    await patch(page, { 'decal.fabric.pattern': 'image' });
    expect(await page.evaluate(() => window.fabricChecks!.printedPixels())).toBeGreaterThan(5000);
    await shoot(page, 'fabric-decal');
    await noErrors();
  });

  test('tent-sheer', async ({ page }) => {
    const { noErrors } = await open(page, 'webgpu');
    await setType(page, 'nylon');
    await drag(page, 'grab', [[0.755, 0.5], [0.86, 0.33]], 40, true);
    await shoot(page, 'tent-sheer');
    await noErrors();
  });

  test('torn-edge', async ({ page }) => {
    const { noErrors } = await open(page, 'webgpu');
    await look(page, [0.2, 0.75, 1.55], [0.18, 0.25, 0.1]);
    await patch(page, { 'tool.radius': 0.16 });
    await drag(page, 'cut', [[0.3, 0.35], [0.45, 0.47], [0.62, 0.42]], 20);
    await advance(page, 40);
    await shoot(page, 'torn-edge');
    await noErrors();
  });

  test('stained', async ({ page }) => {
    const { noErrors } = await open(page, 'webgpu');
    await setType(page, 'knit');
    await patch(page, { 'fabric.color': '#d9cdbb', 'pour.fluid': 'ink' });
    await drag(page, 'pour', [[0.41, 0.1], [0.43, 0.09]], 24);
    await drag(page, 'pour', [[0.46, 0.08], [0.465, 0.08]], 8);
    await drag(page, 'pour', [[0.5, 0.1], [0.505, 0.1]], 3);
    await advance(page, 400);
    await look(page, [-0.05, 1.05, 1.5], [-0.12, 0.6, 0]);
    await shoot(page, 'stained');
    await noErrors();
  });

  test('wet-gloss', async ({ page }) => {
    const { noErrors } = await open(page, 'webgpu');
    await setType(page, 'knit');
    await patch(page, { 'fabric.color': '#3f7f86', 'pour.fluid': 'water' });
    await drag(page, 'pour', [[0.4, 0.1], [0.44, 0.09]], 40);
    await drag(page, 'pour', [[0.62, 0.33], [0.66, 0.35]], 30);
    await look(page, [0.25, 0.8, 1.7], [0.1, 0.35, 0]);
    await advance(page, 40);
    await shoot(page, 'wet-gloss');
    await noErrors();
  });

  test('far-no-moire', async ({ page }) => {
    const { noErrors } = await open(page, 'webgpu');
    await patch(page, { 'fabric.netSize': 0.03 });
    await look(page, [1.2, 1.1, 5.4], [0, 0, 0]);
    await shoot(page, 'far-no-moire');
    await noErrors();
  });
});

test.describe('time', () => {
  test.use({ viewport: { width: 2560, height: 1440 } });
  test('gpu time', async ({ page }) => {
    test.setTimeout(120_000);
    const { noErrors } = await open(page, 'webgpu');
    for (const type of FABRIC_TYPES) {
      await setType(page, type);
      const { all, rest } = await page.evaluate(() => window.fabricChecks!.gpuTime());
      console.log(`${type}: fabric ${(all - rest).toFixed(3)} ms, frame ${all.toFixed(3)} ms of GPU time at 2560x1440`);
      expect(all).toBeGreaterThan(0);
    }
    await noErrors();
  });
});

test.describe('hero', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });
  test('hero', async ({ page }) => {
    const { noErrors } = await open(page, 'webgpu');
    // Three pours of different length, so that the stain has the outline of a spill.
    await drag(page, 'pour', [[0.415, 0.1], [0.43, 0.09]], 30);
    await drag(page, 'pour', [[0.455, 0.08], [0.46, 0.08]], 12);
    await drag(page, 'pour', [[0.5, 0.09], [0.505, 0.1]], 5);
    await advance(page, 240);
    await drag(page, 'grab', [[0.755, 0.5], [0.86, 0.33]], 40, true);
    const png = await shoot(page, 'hero');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1920, 1080]);
    await noErrors();
  });
});
