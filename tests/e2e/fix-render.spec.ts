// What a review of the renderer found: the light on the inside of lifted cloth, pictures with transparency, and changes
// of the environment.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';
import { SETTINGS_SCHEMA, type SettingsPatch } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { trackGpu } from './s8d-resources';
import type {} from './fix-render/harness';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SHOTS = join(ROOT, 'artifacts/shots/fix-render');
const HARNESS = 'tests/e2e/fix-render/harness.html';
const BACKENDS = ['webgpu', 'webgl2'] as const;
type Backend = (typeof BACKENDS)[number];

let server: AppServer;
let harness: PreviewServer;
let harnessUrl: string;
let outDir: string;
test.beforeAll(async () => {
  server = await startProductionServer();
  outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-fix-render-'));
  await build({
    root: ROOT, configFile: false, logLevel: 'warn',
    build: { outDir, emptyOutDir: true, target: 'esnext', rollupOptions: { input: join(ROOT, HARNESS) } },
  });
  harness = await preview({ root: ROOT, configFile: false, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1' } });
  const address = harness.httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('preview server has no port');
  harnessUrl = `http://127.0.0.1:${address.port}/${HARNESS}`;
});
test.afterAll(async () => {
  await server?.close();
  await harness?.close();
  await rm(outDir, { recursive: true, force: true });
});
test.setTimeout(180_000);

async function keep(name: string, url: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `${name}.png`), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
}

/** Mean colour of a part of a picture, given as shares of its size. */
const meanOf = (page: Page, url: string, [x, y, width, height]: readonly [number, number, number, number]) =>
  page.evaluate(async ({ url, x, y, width, height }) => {
    const bitmap = await createImageBitmap(await (await fetch(url)).blob());
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    const { data } = pen.getImageData(x * bitmap.width, y * bitmap.height, width * bitmap.width, height * bitmap.height);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) for (let k = 0; k < 3; k++) sum[k]! += data[i + k]!;
    return sum.map((value) => (value * 4) / data.length);
  }, { url, x, y, width, height });

const farthest = (a: number[], b: number[]) => Math.max(...a.map((value, k) => Math.abs(value - b[k]!)));

test('the inside of a lifted flap is as light on WebGPU as on WebGL2, and the paper shadow is drawn once', async ({ page }) => {
  const errors = collectErrors(page);
  // Counts the render passes into the largest level of the paper shadow.
  await page.addInitScript(() => {
    if (typeof GPUDevice === 'undefined') return;
    const views = new WeakSet<GPUTextureView>();
    const createView = GPUTexture.prototype.createView;
    GPUTexture.prototype.createView = function (descriptor) {
      const view = createView.call(this, descriptor);
      if (this.label === 'paper shadow' && !descriptor?.baseMipLevel) views.add(view);
      return view;
    };
    const begin = GPUCommandEncoder.prototype.beginRenderPass;
    GPUCommandEncoder.prototype.beginRenderPass = function (descriptor) {
      for (const attachment of descriptor.colorAttachments) {
        if (attachment && views.has(attachment.view as GPUTextureView)) Object.assign(window, { paperPasses: ((window as { paperPasses?: number }).paperPasses ?? 0) + 1 });
      }
      return begin.call(this, descriptor);
    };
  });
  const light: Partial<Record<Backend, number[]>> = {};
  for (const backend of BACKENDS) {
    await page.goto(`${harnessUrl}?backend=${backend}`);
    await page.waitForFunction(() => window.flapPicture !== undefined);
    await page.evaluate(() => window.flapPicture!());
    const before = await page.evaluate(() => (window as { paperPasses?: number }).paperPasses ?? 0);
    const picture = await page.evaluate(() => window.flapPicture!());
    const passes = (await page.evaluate(() => (window as { paperPasses?: number }).paperPasses ?? 0)) - before;
    if (backend === 'webgpu') expect.soft(passes, 'paper shadow passes of one frame').toBe(1);
    await keep(`flap-patch-${backend}`, picture);
    light[backend] = await meanOf(page, picture, [0.45, 0.4, 0.1, 0.2]);
  }
  console.log(`flap inside: ${JSON.stringify(light)}`);
  expect(farthest(light.webgpu!, light.webgl2!), 'the same light on both backends').toBeLessThan(6);
  expect(errors).toEqual([]);
});

async function open(page: Page, backend: Backend, settings: SettingsPatch) {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1${backend === 'webgl2' ? '&backend=webgl2' : ''}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(async (settings) => {
    const app = window.__fluidFabric!;
    await app.ready;
    app.patchSettings({ 'post.grain': 0, ...settings });
    app.setCamera([0, 0, 3], [0, 0, 0]);
    await app.advance(2);
  }, settings);
  return {
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    },
  };
}

type Picture = 'star' | 'nothing' | 'checkers' | { readonly fill: string; readonly hole?: boolean };
const CHOSEN = { backgroundImage: 'background.mode', objectDecal: 'decal.object.pattern' } as const;

/** Drops a painted PNG on the window, as a user would, and waits until it is in the scene. */
async function drop(page: Page, slot: keyof typeof CHOSEN, picture: Picture): Promise<void> {
  await page.evaluate(async ({ slot, picture }) => {
    const side = picture === 'checkers' ? 4096 : 512;
    const image = new OffscreenCanvas(side, side);
    const pen = image.getContext('2d')!;
    if (picture === 'star') {
      pen.fillStyle = '#ffffff';
      pen.beginPath();
      for (let i = 0; i < 10; i++) {
        const [angle, radius] = [(i * Math.PI) / 5 - Math.PI / 2, i % 2 ? 105 : 250];
        pen.lineTo(256 + radius * Math.cos(angle), 256 + radius * Math.sin(angle));
      }
      pen.fill();
    } else if (picture === 'checkers') {
      const data = pen.createImageData(side, side);
      for (let i = 0; i < side * side; i++) data.data.set(((i % side) + Math.floor(i / side)) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255], i * 4);
      pen.putImageData(data, 0, 0);
    } else if (picture !== 'nothing') {
      pen.fillStyle = picture.fill;
      pen.fillRect(0, 0, side, side);
      // One transparent pixel in a corner sends the picture the way of the transparent ones.
      if (picture.hole) pen.clearRect(0, 0, 1, 1);
    }
    const data = new DataTransfer();
    data.items.add(new File([await image.convertToBlob()], `${Math.random()}.png`, { type: 'image/png' }));
    const zone = document.querySelector(`.drop-zone[data-slot="${slot}"]`)!;
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, { slot, picture });
  await expect.poll(() => page.evaluate((key) => window.__fluidFabric!.getSettings()[key], CHOSEN[slot])).toBe('image');
  // The line with the name of the file changes when the new picture is in the scene.
  await expect.poll(() => page.locator('#notice').evaluate((notice) => (notice as HTMLElement).hidden)).toBe(true);
}

/** A patched setting reaches the scene with the next frame. */
const capture = (page: Page) => page.evaluate(async () => {
  const app = window.__fluidFabric!;
  await app.advance(1);
  return app.capture();
});
const patch = (page: Page, settings: SettingsPatch) => page.evaluate((s) => window.__fluidFabric!.patchSettings(s), settings);

/** How many pixels of `after` are darker than in `before`, and by how much at most. */
const darkened = (page: Page, before: string, after: string) => page.evaluate(async (urls) => {
  const [a, b] = await Promise.all(urls.map(async (url) => {
    const bitmap = await createImageBitmap(await (await fetch(url)).blob());
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    return pen.getImageData(0, 0, bitmap.width, bitmap.height).data;
  }));
  let [count, most] = [0, 0];
  const box = [1e9, 1e9, 0, 0];
  for (let i = 0; i < a!.length; i += 4) {
    const darker = Math.max(...[0, 1, 2].map((k) => a![i + k]! - b![i + k]!));
    if (darker > 8) {
      count++;
      const [x, y] = [(i / 4) % 1280, Math.floor(i / 4 / 1280)];
      box.splice(0, 4, Math.min(box[0]!, x), Math.min(box[1]!, y), Math.max(box[2]!, x), Math.max(box[3]!, y));
    }
    most = Math.max(most, darker);
  }
  return { count, most, box };
}, [before, after]);

for (const backend of BACKENDS) {
  test(`a white star on transparency has no dark edge on a white object, ${backend}`, async ({ page }) => {
    const { noErrors } = await open(page, backend, {
      'object.kind': 'sphere', 'object.color': '#ffffff', 'object.metalness': 0, 'object.roughness': 0.5,
      'decal.object.v': 0.5, 'decal.object.u': 0.25,
    });
    await drop(page, 'objectDecal', 'star');
    // Paused, or the threads move between two pictures.
    await page.getByRole('button', { name: 'Pause' }).click();
    for (const scale of [0.12, 0.5]) {
      await patch(page, { 'decal.object.scale': scale, 'decal.object.pattern': 'none' });
      const bare = await capture(page);
      await patch(page, { 'decal.object.pattern': 'image' });
      const starred = await capture(page);
      const found = await darkened(page, bare, starred);
      console.log(`${backend} star ${scale}: ${JSON.stringify(found)}`);
      await keep(`sticker-white-${scale}-${backend}`, starred);
      await patch(page, { 'object.color': '#b5403a' });
      await keep(`sticker-red-${scale}-${backend}`, await capture(page));
      await patch(page, { 'object.color': '#ffffff' });
      expect(found.count, `pixels darker than the white object, size ${scale}`).toBe(0);
    }
    // Without filtering, every pixel of a fine pattern is either black or white.
    await drop(page, 'objectDecal', { fill: '#bcbcbc' });
    const grey = await capture(page);
    await drop(page, 'objectDecal', 'checkers');
    const black = await darkened(page, grey, await capture(page));
    console.log(`${backend} fine checkers: ${JSON.stringify(black)}`);
    expect(black.count, 'black pixels in a smoothed pattern').toBeLessThan(1000);
    await noErrors();
  });

  test(`a transparent background picture shows colour A, and an opaque one is filtered as before, ${backend}`, async ({ page }) => {
    const { noErrors } = await open(page, backend, { 'background.colorA': '#3a7fbf' });
    /** A part of the wall, above the object. */
    const wall = [0.05, 0.05, 0.2, 0.25] as const;
    const shown = async (picture: Picture) => {
      await drop(page, 'backgroundImage', picture);
      return meanOf(page, await capture(page), wall);
    };
    for (const style of ['realistic', 'toon'] as const) {
      await patch(page, { 'style.mode': style });
      const [color, nothing] = [await shown({ fill: '#3a7fbf' }), await shown('nothing')];
      console.log(`${backend} ${style} colour ${color} transparent ${nothing}`);
      expect(farthest(color, nothing), `${style}: transparent is colour A`).toBeLessThan(3);
    }
    // A transparent picture is decoded by the shader instead of the sampler, and has the same colours.
    const [solid, holed] = [await shown({ fill: '#bf7f3a' }), await shown({ fill: '#bf7f3a', hole: true })];
    console.log(` solid ${solid} holed ${holed}`);
    expect(farthest(solid, holed), 'the same colour with and without transparency').toBeLessThan(3);
    // Half of the light of white: 188 in sRGB, and not the 128 of a mean that was taken before decoding.
    const [even, checkers] = [await shown({ fill: '#bcbcbc' }), await shown('checkers')];
    console.log(`${backend} grey ${even} checkers ${checkers}`);
    expect(farthest(even, checkers), 'an opaque picture is averaged in linear light').toBeLessThan(8);
    await noErrors();
  });
}

test('changes of the environment leave no buffers behind', async ({ page }) => {
  await trackGpu(page);
  const { noErrors } = await open(page, 'webgpu', {});
  const names = (SETTINGS_SCHEMA['light.environment'] as { readonly options: readonly string[] }).options;
  const rounds = (count: number) => page.evaluate(async ({ names, count }) => {
    for (let i = 0; i < count; i++) {
      for (const name of names) {
        window.__fluidFabric!.patchSettings({ 'light.environment': name as 'studio' });
        await window.__fluidFabric!.advance(1);
      }
    }
    const { buffers, bufferBytes } = window.__gpu!.counts();
    return { buffers, bufferBytes };
  }, { names, count });
  const warm = await rounds(1);
  expect(await rounds(10), 'buffers alive after ten more rounds through all environments').toEqual(warm);
  await noErrors();
});
