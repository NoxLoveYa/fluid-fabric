// The stage on both backends, drawn on the page in tests/e2e/f1/ with the stub simulation.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';
import type { SettingsPatch } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import type {} from './f1/harness';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SHOTS = join(ROOT, 'artifacts/shots/f1');
const HARNESS = 'tests/e2e/f1/harness.html';
/** Share of the pixels that must change for two pictures to count as different. */
const VISIBLE = 0.004;

/** The defaults that part F1 proposes. The shots show them, except for hero-default. */
const PROPOSED: SettingsPatch = {
  'post.toneMapping': 'neutral', 'object.clearcoat': 0.8, 'background.colorA': '#f7d9b8', 'background.colorB': '#e39468',
};
/** Threads so thin that the object can be judged on its own. */
const BARE: SettingsPatch = { ...PROPOSED, 'fabric.threadThickness': 0.02 };
const METAL: SettingsPatch = { 'object.metalness': 1, 'object.roughness': 0.14, 'object.color': '#d8d4d0' };

const ENVIRONMENTS = ['studio', 'softbox', 'neon', 'sunset', 'gallery', 'night'] as const;
const BACKGROUNDS = ['solid', 'gradient', 'grid', 'image'] as const;
const PATTERNS = ['none', 'stripes', 'dots', 'stars', 'swirl', 'image'] as const;

/** Every setting of the four groups, with values across its range and what it needs to show. */
const SWEEPS: readonly (readonly [keyof SettingsPatch, readonly (string | number)[], SettingsPatch?])[] = [
  ['object.color', ['#e9e2d8', '#1d5c4a', '#101010']],
  ['object.roughness', [0, 0.3, 1], { 'object.metalness': 1, 'object.clearcoat': 0 }],
  ['object.metalness', [0, 0.5, 1]],
  ['object.clearcoat', [0, 0.5, 1], { 'object.color': '#101010', 'object.roughness': 1 }],
  ['light.intensity', [0, 0.5, 1, 3]],
  ['light.rotation', [0, 90, 180, 270]],
  ['light.key', [0, 2, 6]],
  ['background.colorA', ['#f3efe9', '#3f6f9f']],
  ['background.colorB', ['#b9aecb', '#203040']],
  ['decal.object.color', ['#ff7a3d', '#2040c0']],
  ['decal.object.u', [0, 0.25, 0.4, 0.75]],
  ['decal.object.v', [0, 0.5, 1]],
  ['decal.object.scale', [0.05, 0.35, 1]],
  ['decal.object.rotation', [-180, -60, 30]],
  ['decal.object.opacity', [0, 0.5, 1]],
];

let url: string;
let server: PreviewServer;
let outDir: string;
test.beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-f1-'));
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

async function open(page: Page, backend: Backend) {
  const errors = collectErrors(page);
  await page.goto(`${url}?backend=${backend}`);
  await page.waitForFunction(() => window.stageChecks !== undefined);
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
const setAsset = (page: Page, ...args: Parameters<NonNullable<Window['stageChecks']>['setAsset']>) =>
  page.evaluate(([slot, picture]) => window.stageChecks!.setAsset(slot, picture), args);

/** Draws and gives the PNG. The simulation stands still, because its moving cloth would count as a change. */
async function draw(page: Page): Promise<Buffer> {
  const data = await page.evaluate(() => window.__fluidFabric!.capture());
  return Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
}

async function save(name: string, png: Buffer): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `${name}.png`), png);
}

/** Shares of changed pixels for every pair, and the spread of brightness of every picture. The page decodes them. */
const compare = (page: Page, pngs: readonly Buffer[]) => page.evaluate(async (images) => {
  const [width, height] = [320, 180];
  const pen = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  const pixels: Uint8ClampedArray[] = [];
  for (const image of images) {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
    // The net leaves some pixels translucent, so the picture before would shine through.
    pen.clearRect(0, 0, width, height);
    pen.drawImage(bitmap, 0, 0, width, height);
    pixels.push(pen.getImageData(0, 0, width, height).data);
  }
  const pairs: { a: number; b: number; changed: number }[] = [];
  for (let b = 0; b < pixels.length; b++) {
    for (let a = 0; a < b; a++) {
      let changed = 0;
      for (let i = 0; i < width * height * 4; i += 4) {
        if (Math.max(...[0, 1, 2].map((k) => Math.abs(pixels[a]![i + k]! - pixels[b]![i + k]!))) > 8) changed++;
      }
      pairs.push({ a, b, changed: changed / (width * height) });
    }
  }
  const spreads = pixels.map((data) => {
    const sorted = Array.from({ length: width * height }, (_, i) => data[i * 4]! + data[i * 4 + 1]! + data[i * 4 + 2]!).sort((x, y) => x - y);
    return sorted[Math.floor(sorted.length * 0.98)]! - sorted[Math.floor(sorted.length * 0.02)]!;
  });
  return { pairs, spreads };
}, pngs.map((png) => png.toString('base64')));

async function expectAllDifferent(page: Page, names: readonly (string | number)[], pngs: readonly Buffer[]): Promise<void> {
  const { pairs, spreads } = await compare(page, pngs);
  spreads.forEach((spread, i) => expect.soft(spread, `${names[i]} is blank`).toBeGreaterThan(40));
  for (const { a, b, changed } of pairs) expect.soft(changed, `${names[a]} looks like ${names[b]}`).toBeGreaterThan(VISIBLE);
}

/** Pours a short line of ink over the top of the knot. */
async function pour(page: Page, frames = 60): Promise<void> {
  await page.evaluate(async (count) => {
    const hook = window.__fluidFabric!;
    hook.setTool('pour');
    for (let i = 0; i <= count; i++) {
      hook.pointer({ phase: i === 0 ? 'down' : i === count ? 'up' : 'move', x: 0.4 + (0.12 * i) / count, y: 0.14 });
      await hook.advance(1);
    }
    await hook.advance(30);
  }, frames);
}

for (const backend of ['webgpu', 'webgl2'] as const) {
  test.describe(backend, () => {
    test.setTimeout(120_000);
    const keep = async (name: string, png: Buffer) => {
      if (backend === 'webgpu') await save(name, png);
    };

    test('gives every environment, background and decal its own picture', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      await patch(page, PROPOSED);
      await setAsset(page, 'backgroundImage', 'landscape');
      await setAsset(page, 'objectDecal', 'badge');
      await pour(page);

      const environments: Buffer[] = [];
      for (const name of ENVIRONMENTS) {
        await patch(page, { 'light.environment': name });
        environments.push(await draw(page));
        await keep(`env-${name}`, environments.at(-1)!);
      }
      await expectAllDifferent(page, ENVIRONMENTS, environments);
      if (backend === 'webgl2') await save('webgl2-studio', environments[0]!);
      await patch(page, { 'light.environment': 'studio' });

      const backgrounds: Buffer[] = [];
      for (const mode of BACKGROUNDS) {
        await patch(page, { 'background.mode': mode });
        backgrounds.push(await draw(page));
        await keep(`background-${mode}`, backgrounds.at(-1)!);
      }
      await expectAllDifferent(page, BACKGROUNDS, backgrounds);

      await patch(page, { ...BARE, 'background.mode': 'gradient', 'decal.object.scale': 0.7 });
      const decals: Buffer[] = [];
      for (const pattern of PATTERNS) {
        await patch(page, { 'decal.object.pattern': pattern });
        decals.push(await draw(page));
        if (pattern !== 'none') await keep(`decal-${pattern}`, decals.at(-1)!);
      }
      await expectAllDifferent(page, PATTERNS, decals);
      await noErrors();
    });

    test('shows every setting over its whole range', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      const base = await page.evaluate(() => ({ ...window.__fluidFabric!.getSettings() }));
      for (const [key, values, needs] of SWEEPS) {
        await patch(page, { ...base, ...BARE, 'decal.object.pattern': 'stars', ...needs });
        const pngs: Buffer[] = [];
        for (const value of values) {
          await patch(page, { [key]: value });
          pngs.push(await draw(page));
        }
        await expectEachStepVisible(page, key, values, pngs);
      }
      await noErrors();
    });

    test('stands in for missing pictures, and takes new outputs', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      await patch(page, PROPOSED);
      const plain = await draw(page);
      await patch(page, { 'background.mode': 'image', 'decal.object.pattern': 'image' });
      const missing = await draw(page);
      await setAsset(page, 'backgroundImage', 'landscape');
      const shown = await draw(page);
      await setAsset(page, 'backgroundImage', null);
      const removed = await draw(page);
      await page.evaluate(() => window.stageChecks!.reload());
      const generation = await page.evaluate(() => window.__fluidFabric!.simulation.outputs.generation);
      expect(generation).toBeGreaterThan(1);
      const rebound = await draw(page);
      const { pairs, spreads } = await compare(page, [plain, missing, shown, removed, rebound]);
      const changed = (x: number, y: number) => pairs.find(({ a, b }) => a === x && b === y)!.changed;
      for (const spread of spreads) expect(spread).toBeGreaterThan(40);
      expect(changed(0, 1)).toBeLessThan(VISIBLE);
      expect(changed(1, 2)).toBeGreaterThan(0.2);
      expect(changed(1, 3)).toBeLessThan(VISIBLE);
      expect(changed(3, 4)).toBeLessThan(VISIBLE);
      await noErrors();
    });

    test('gives back what it takes', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      const counts = await page.evaluate(async () => {
        const checks = window.stageChecks!;
        const seen: { textures: number; geometries: number }[] = [];
        for (let i = 0; i <= 20; i++) {
          await checks.setAsset('backgroundImage', 'landscape');
          await checks.setAsset('objectDecal', 'badge');
          await checks.recreate();
          seen.push(checks.counts());
        }
        return seen;
      });
      expect(counts[0]!.textures).toBeGreaterThan(0);
      expect(counts[0]!.geometries).toBeGreaterThan(0);
      expect(counts.at(-1)).toEqual(counts[0]);
      await noErrors();
    });
  });
}

/** Neighbouring values must differ. Both ends of an angle may meet again. */
async function expectEachStepVisible(page: Page, key: string, values: readonly (string | number)[], pngs: readonly Buffer[]): Promise<void> {
  const { pairs } = await compare(page, pngs);
  for (const { a, b, changed } of pairs) {
    if (b === a + 1) expect.soft(changed, `${key}: ${values[a]} looks like ${values[b]}`).toBeGreaterThan(VISIBLE / 4);
  }
}

test('shots of the object, and of the default scene', async ({ page }) => {
  const { noErrors } = await open(page, 'webgpu');
  await patch(page, { ...BARE, ...METAL });
  await save('metal', await draw(page));
  await patch(page, { 'object.metalness': 0, 'object.roughness': 0.5, 'object.color': '#1f1d24', 'object.clearcoat': 1 });
  await save('clearcoat', await draw(page));
  await patch(page, {
    ...PROPOSED, 'object.color': '#e9e2d8', 'object.roughness': 0.35, 'fabric.threadThickness': 0.08,
    'decal.object.pattern': 'stripes', 'decal.object.scale': 0.8, 'decal.object.color': '#6a35d9',
  });
  await save('decal-object', await draw(page));
  await patch(page, { ...BARE, 'decal.object.pattern': 'none' });
  await pour(page, 70);
  await page.evaluate(() => window.__fluidFabric!.setCamera([-0.05, 0.95, 1.55], [-0.12, 0.62, 0]));
  await page.evaluate(() => window.__fluidFabric!.advance(90));
  await save('object-film', await draw(page));
  await noErrors();
});

test.describe('hero', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });
  for (const [name, settings] of [['hero-default', {}], ['hero-proposed', PROPOSED]] as const) {
    test(name, async ({ page }) => {
      const { noErrors } = await open(page, 'webgpu');
      await patch(page, settings);
      await pour(page, 70);
      const png = await draw(page);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1920, 1080]);
      await save(name, png);
      const time = await page.evaluate(async () => {
        await window.__fluidFabric!.advance(60);
        return window.__fluidFabric!.renderGpuMs();
      });
      console.log(`${name}: ${time?.toFixed(3)} ms of GPU time at 1920x1080`);
      expect(time).toBeGreaterThan(0);
      await noErrors();
    });
  }
});
