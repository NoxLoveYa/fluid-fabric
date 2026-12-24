// The library with real clicks, keys, files and downloads.

import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { PRESETS } from '../../src/app/presets';
import { encodeLink } from '../../src/app/share';
import { defaultSettings, type SettingKey, type Settings } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { file as testFile, glb, box, watertightGlb } from '../unit/s1/testFiles';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/f6/', import.meta.url));
const COPIES = join(tmpdir(), 'opencode', 'fluid-fabric', 'f6');
const FULL_HD = { width: 1920, height: 1080 };
const PHONE = { width: 390, height: 844 };

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
  await mkdir(SHOTS, { recursive: true });
  await mkdir(COPIES, { recursive: true });
});
test.afterAll(async () => {
  await server?.close();
});

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  const { backend, adapter } = await page.evaluate(async () => {
    await window.__fluidFabric!.ready;
    return { backend: window.__fluidFabric!.backend, adapter: window.__fluidFabric!.adapter };
  });
  if (backend === 'webgpu') expect(adapter.isFallback, 'software adapter').toBe(false);
}
async function open(page: Page, more = '') {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&sim=stub${more}`);
  await ready(page);
  return {
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    },
  };
}
const advance = (page: Page, frames = 1) => page.evaluate((n) => window.__fluidFabric!.advance(n), frames);
const settingsOf = (page: Page) => page.evaluate(() => ({ ...window.__fluidFabric!.getSettings() })) as Promise<Settings>;
const valueOf = async (page: Page, key: SettingKey) => (await settingsOf(page))[key];
/** Waits until every transition is over. Endless animations are left alone. */
const settle = (page: Page) => page.evaluate(async () => {
  const isMoving = ({ playState, effect }: Animation) => playState === 'running' && effect?.getComputedTiming().iterations !== Infinity;
  while (document.getAnimations().some(isMoving)) await new Promise(requestAnimationFrame);
});
async function shoot(page: Page, name: string): Promise<void> {
  await expect(page.locator('#notice:visible', { hasText: 'Preparing' })).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: `${SHOTS}${name}.png` });
  await copyFile(`${SHOTS}${name}.png`, join(COPIES, `${name}.png`));
}
const notice = (page: Page) => page.locator('#notice');
const row = (page: Page, key: SettingKey) => page.locator(`[data-setting="${key}"]`);
async function openLooks(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Looks', exact: true }).click();
  await expect(page.locator('.looks-panel')).toBeVisible();
  await expect(page.locator('.looks-panel')).not.toHaveAttribute('data-painting');
}
async function openSection(page: Page, group: string): Promise<void> {
  if (!(await page.locator('.panel.open').count())) await page.locator('.toolbar .settings').click();
  const section = page.locator(`[data-group="${group}"]`);
  if ((await section.getAttribute('open')) === null) await section.locator('summary').click();
  await settle(page);
}
/** Pours for a while, so that a picture shows fluid. */
async function pour(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const { pointer, advance: run } = window.__fluidFabric!;
    pointer({ phase: 'down', x: 0.47, y: 0.3 });
    await run(90);
    pointer({ phase: 'up', x: 0.47, y: 0.3 });
    await run(20);
  });
}

type Upload = { readonly name: string; readonly mimeType: string; readonly buffer: Buffer };
const asUpload = (name: string, content: ArrayBuffer | string, mimeType = ''): Upload =>
  ({ name, mimeType, buffer: typeof content === 'string' ? Buffer.from(content) : Buffer.from(content) });
/** Rings in two colours, drawn in the page. */
async function picture(page: Page, name: string, a: string, b: string): Promise<Upload> {
  const data = await page.evaluate(([front, back]) => {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 320;
    const context = canvas.getContext('2d')!;
    context.fillStyle = back!;
    context.fillRect(0, 0, 480, 320);
    context.strokeStyle = front!;
    context.lineWidth = 22;
    for (const r of [30, 80, 130, 180, 230]) {
      context.beginPath();
      context.arc(240, 160, r, 0, 7);
      context.stroke();
    }
    return canvas.toDataURL('image/png').split(',')[1]!;
  }, [a, b]);
  return { name, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') };
}
async function choose(page: Page, key: SettingKey, option: string, file: Upload): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await row(page, key).locator(`[data-value="${option}"]`).click();
  await (await chooser).setFiles(file);
}
/** The import window opens instead of the picker of the browser. */
const importModel = (page: Page) => page.getByRole('dialog', { name: 'Import a model' });
async function chooseModel(page: Page, file: Upload): Promise<void> {
  await row(page, 'object.kind').locator('[data-value="upload"]').click();
  await importModel(page).getByLabel('Choose a model').setInputFiles(file);
}
/** Mean colour of a part of the canvas, given in fractions of its size. */
const colourAt = (page: Page, x: number, y: number, size = 0.03) => page.evaluate(async ([fx, fy, part]) => {
  const image = new Image();
  image.src = await window.__fluidFabric!.capture();
  await image.decode();
  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  const [w, h] = [image.width, image.height];
  context.drawImage(image, fx! * w, fy! * h, part! * w, part! * h, 0, 0, 1, 1);
  return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)] as [number, number, number];
}, [x, y, size]);
const far = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]!));

// ---------- looks ----------

test('a preset changes the whole scene and leaves quality and tools alone', async ({ page }) => {
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await open(page);
  await page.evaluate(() => window.__fluidFabric!.patchSettings({ 'post.vignette': 1, 'tool.radius': 0.2 }));
  await openLooks(page);
  for (const preset of PRESETS) {
    await page.locator(`[data-look="${preset.id}"]`).click();
    await expect(page.locator(`[data-look="${preset.id}"]`)).toHaveAttribute('aria-pressed', 'true');
    await advance(page, 2);
    const settings = await settingsOf(page);
    expect(settings).toMatchObject(preset.patch);
    expect(settings['tool.radius']).toBe(0.2);
    expect(settings['post.vignette']).toBe(preset.patch['post.vignette']);
  }
  // The offer to undo, and no word about a missing file.
  await expect(notice(page)).toContainText('Now showing');
  await noErrors();
});

test('D gives a new look each time, and the same ones for the same seed', async ({ page }) => {
  const first = await open(page, '&seed=11');
  const colours = async () => {
    const seen: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('d');
      await advance(page);
      seen.push(await valueOf(page, 'background.colorA'));
    }
    return seen;
  };
  const seen = await colours();
  expect(new Set(seen).size).toBe(4);
  await first.noErrors();
  await page.reload();
  await ready(page);
  expect(await colours()).toEqual(seen);
});

test('a saved look survives a reload, and a deleted one comes back with Undo', async ({ page }) => {
  const { noErrors } = await open(page);
  await page.keyboard.press('d');
  const saved = await settingsOf(page);
  await openLooks(page);
  await page.getByLabel('Name for the look').fill('  Rainy <b>Tuesday</b> ');
  await page.getByRole('button', { name: 'Save look' }).click();
  await page.reload();
  await ready(page);
  expect(await settingsOf(page)).toEqual(defaultSettings());
  await openLooks(page);
  const tile = page.getByRole('button', { name: 'Rainy <b>Tuesday</b>', exact: true });
  await tile.click();
  expect(await settingsOf(page)).toEqual(saved);

  await tile.hover();
  await page.getByRole('button', { name: 'Delete Rainy' }).click();
  await expect(tile).toHaveCount(0);
  await notice(page).getByRole('button', { name: 'Undo' }).click();
  await expect(tile).toHaveCount(1);
  await noErrors();
});

test('storage that is full or blocked leads to a message and not to a crash', async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    IDBFactory.prototype.open = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
  });
  const { noErrors } = await open(page);
  await openLooks(page);
  await page.getByRole('button', { name: 'Save look' }).click();
  await expect(notice(page)).toContainText('no room');
  await openSection(page, 'background');
  await choose(page, 'background.mode', 'image', await picture(page, 'rings.png', '#ffffff', '#203080'));
  await expect(notice(page)).toContainText('After a reload it is gone');
  expect(await valueOf(page, 'background.mode')).toBe('image');
  await noErrors();
});

// ---------- link ----------

test('a copied link opens the same look, and a bad one opens the default with a message', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { noErrors } = await open(page);
  await page.keyboard.press('d');
  const shared = await settingsOf(page);
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(notice(page)).toContainText('Link copied');
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toContain('#s=1.');

  const openHash = async (hash: string) => {
    await page.goto('about:blank');
    await page.goto(`${server.url}?test=1&sim=stub${hash}`);
    await ready(page);
  };
  await openHash(new URL(link).hash);
  expect(await settingsOf(page)).toEqual(shared);
  await expect(notice(page)).toBeHidden();

  await openHash('#s=1.broken');
  expect(await settingsOf(page)).toEqual(defaultSettings());
  await expect(notice(page)).toContainText('damaged');

  const withFiles = { ...defaultSettings(), 'object.kind': 'upload', 'background.mode': 'image', 'fabric.color': '#224466' } as const;
  await openHash(await encodeLink(withFiles));
  expect(await settingsOf(page)).toMatchObject({ 'object.kind': 'knot', 'background.mode': 'gradient', 'fabric.color': '#224466' });
  await expect(notice(page)).toContainText('not included');
  await noErrors();
});

// ---------- files ----------

test('an own model, background and decal appear, and come back after a reload', async ({ page }) => {
  const { noErrors } = await open(page);
  // A bare object in one place, so that the pictures can be told from it.
  await page.evaluate(() => window.__fluidFabric!.patchSettings({ 'fabric.sheerness': 1, 'object.color': '#ffffff' }));
  await advance(page, 2);
  const before = { corner: await colourAt(page, 0.05, 0.75) };

  await openSection(page, 'background');
  await choose(page, 'background.mode', 'image', await picture(page, 'rings.png', '#10d060', '#0a3015'));
  await expect(row(page, 'background.mode').locator('+ .file-line')).toContainText('rings.png');
  await advance(page, 2);
  const corner = await colourAt(page, 0.05, 0.75);
  expect(far(corner, before.corner)).toBeGreaterThan(60);

  await openSection(page, 'object');
  await chooseModel(page, asUpload('column.glb', watertightGlb()));
  await importModel(page).getByRole('button', { name: 'Import', exact: true }).click();
  await expect(row(page, 'object.kind').locator('+ .file-line')).toContainText('column.glb');
  await advance(page, 2);
  const plain = await page.evaluate(() => window.__fluidFabric!.capture());

  await openSection(page, 'decal');
  await choose(page, 'decal.object.pattern', 'image', await picture(page, 'print.png', '#ff0000', '#0000ff'));
  await expect(row(page, 'decal.object.pattern').locator('+ .file-line')).toContainText('print.png');
  await page.evaluate(() => window.__fluidFabric!.patchSettings({ 'decal.object.scale': 1 }));
  await advance(page, 2);
  expect(await page.evaluate(() => window.__fluidFabric!.capture())).not.toBe(plain);
  await shoot(page, 'uploads');

  await page.reload();
  await ready(page);
  await openSection(page, 'background');
  await row(page, 'background.mode').locator('[data-value="image"]').click();
  await advance(page, 2);
  expect(far(await colourAt(page, 0.05, 0.75), corner)).toBeLessThan(25);

  await page.getByRole('button', { name: 'Remove the file, Background' }).click();
  expect(await valueOf(page, 'background.mode')).toBe('gradient');
  await noErrors();
});

test('a file that cannot be used is turned down with a reason, and the scene stays', async ({ page }) => {
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await open(page);
  await openSection(page, 'object');
  const outside = glb([box(1, 1, 1)], { images: [{ uri: 'texture.png' }], buffers: [{ byteLength: 8, uri: 'other.bin' }] });
  const files: readonly (readonly [Upload, RegExp])[] = [
    [asUpload('notes.txt', 'hello', 'text/plain'), /Use GLB, GLTF, OBJ, STL, PLY or FBX/],
    [asUpload('empty.obj', ''), /empty/],
    [asUpload('broken.glb', 'not a model'), /one GLB file with everything inside/],
    [asUpload('outside.glb', outside), /one GLB file with everything inside/],
    [asUpload('points.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\n'), /no surface/],
  ];
  for (const [file, message] of files) {
    await chooseModel(page, file);
    await expect(importModel(page), file.name).toContainText(message);
    await page.keyboard.press('Escape');
    await expect(importModel(page)).toHaveCount(0);
    expect(await valueOf(page, 'object.kind'), file.name).toBe('knot');
  }
  await pour(page);
  await shoot(page, 'upload-error');
  await openSection(page, 'background');
  await choose(page, 'background.mode', 'image', asUpload('broken.png', 'not a picture', 'image/png'));
  await expect(notice(page)).toContainText('damaged');
  expect(await valueOf(page, 'background.mode')).toBe('gradient');
  await noErrors();
});

test('a dropped picture goes where it is dropped, and a dropped model becomes the object', async ({ page }) => {
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await open(page);
  const drag = (type: string, target: string, { name, mimeType, buffer }: Upload) => page.evaluate(([event, at, title, mime, data]) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data!), (char) => char.charCodeAt(0))], title!, { type: mime! }));
    document.querySelector(at!)!.dispatchEvent(new DragEvent(event!, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, [type, target, name, mimeType, buffer.toString('base64')]);
  await pour(page);
  const rings = await picture(page, 'rings.png', '#ff5a1c', '#ffe9dc');
  await drag('dragenter', '#scene', rings);
  await drag('dragover', '[data-slot="objectDecal"]', rings);
  await expect(page.locator('.drop-zone:visible')).toHaveCount(3);
  await shoot(page, 'drop');
  await drag('drop', '[data-slot="objectDecal"]', rings);
  await expect(page.locator('.drop-zones')).toBeHidden();
  await expect.poll(() => valueOf(page, 'decal.object.pattern')).toBe('image');

  const column = asUpload('column.glb', await testFile('column.glb', watertightGlb()).arrayBuffer());
  await drag('dragenter', '#scene', column);
  await expect(page.locator('.drop-zone:visible')).toHaveCount(1);
  await drag('drop', '[data-slot="objectModel"]', column);
  await importModel(page).getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => valueOf(page, 'object.kind')).toBe('upload');
  await noErrors();
});

// ---------- export ----------

test('P saves a PNG in the size of the canvas', async ({ page }) => {
  const { noErrors } = await open(page);
  const download = page.waitForEvent('download');
  await page.keyboard.press('p');
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(/^fluid-fabric-[\d-]+\.png$/);
  const png = await readFile(await saved.path());
  const canvas = await page.evaluate(() => {
    const { width, height } = document.querySelector('canvas')!;
    return { width, height };
  });
  expect({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) }).toEqual(canvas);
  await noErrors();
});

test('V records a WebM that plays and knows its length', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await open(page);
  await page.keyboard.press('v');
  await expect(page.getByRole('button', { name: 'Stop recording' })).toBeVisible();
  const time = page.locator('.library-bar .time');
  await page.evaluate(async () => {
    const { pointer, advance: run } = window.__fluidFabric!;
    pointer({ phase: 'down', x: 0.47, y: 0.3 });
    while (document.querySelector('.library-bar .time')!.textContent !== '0:03') await run(1);
    pointer({ phase: 'up', x: 0.47, y: 0.3 });
  });
  await expect(time).toHaveText('0:03');
  await shoot(page, 'recording');
  const download = page.waitForEvent('download');
  await page.keyboard.press('v');
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(/\.webm$/);
  const body = await readFile(await saved.path());
  await page.route('**/recorded.webm', (route) => route.fulfill({ body, contentType: 'video/webm' }));
  const video = await page.evaluate(async () => {
    const element = document.createElement('video');
    element.muted = true;
    element.src = '/recorded.webm';
    await new Promise((resolve, reject) => {
      element.onloadedmetadata = resolve;
      element.onerror = () => reject(new Error(element.error?.message));
    });
    const moved = new Promise((resolve) => (element.ontimeupdate = () => element.currentTime > 0.2 && resolve(null)));
    await element.play();
    await moved;
    const { duration, videoWidth, videoHeight } = element;
    return { duration, videoWidth, videoHeight };
  });
  expect(video.duration).toBeGreaterThan(2);
  expect(video.duration).toBeLessThan(20);
  expect([video.videoWidth, video.videoHeight]).toEqual([1920, 1080]);
  await expect(page.getByRole('button', { name: 'Record video' })).toBeVisible();
  await noErrors();
});

// ---------- quality ----------

test('a tier change keeps the settings, and the library goes on working', async ({ page }) => {
  const { noErrors } = await open(page);
  await page.keyboard.press('d');
  const before = await settingsOf(page);
  await page.evaluate(() => window.__fluidFabric!.patchSettings({ 'quality.tier': 'high' }));
  await advance(page, 3);
  expect(await settingsOf(page)).toEqual({ ...before, 'quality.tier': 'high' });
  await pour(page);
  expect(await page.evaluate(() => window.__fluidFabric!.simulation.stats.liveParticles)).toBeGreaterThan(0);
  await noErrors();
});

test('under load the picture gets smaller by itself', async ({ page }) => {
  // The normal frame loop, with a simulation that says it takes 30 ms for each tick.
  const errors = collectErrors(page);
  const canvasWidth = () => page.evaluate(() => document.querySelector('canvas')!.width);
  await page.setViewportSize({ width: 1000, height: 600 });
  await page.goto(`${server.url}?sim=stub&simMs=30`);
  await expect.poll(canvasWidth, { timeout: 20_000 }).toBe(700);
  await page.goto(`${server.url}?sim=stub&simMs=0.2`);
  await expect(page.locator('.library-bar')).toBeVisible();
  await expect.poll(canvasWidth).toBe(1000);
  expect(errors).toEqual([]);
});

// ---------- pictures for the eye ----------

test('screenshots of the library', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await open(page);
  await pour(page);
  await openLooks(page);
  await page.locator('[data-look="late-ultramarine"]').click();
  await page.getByRole('button', { name: 'Save look' }).click();
  await pour(page);
  await page.locator('.looks-panel .panel-body').evaluate((body) => body.scrollTo(0, 0));
  await shoot(page, 'library');
  await page.locator('[data-look="rain-on-chrome"]').click();
  await pour(page);
  await shoot(page, 'library-dark');
  await page.setViewportSize(PHONE);
  await page.evaluate(() => window.__fluidFabric!.patchSettings({}));
  await openLooks(page);
  await page.locator('[data-look="soft-boiled"]').click();
  await pour(page);
  await shoot(page, 'library-phone');
  await page.getByRole('button', { name: 'Close looks' }).click();
  await advance(page, 30);
  await shoot(page, 'library-phone-closed');
  await noErrors();
});

test('screenshots of every preset', async ({ page }) => {
  test.setTimeout(120_000);
  const { noErrors } = await open(page);
  await openLooks(page);
  for (const { id } of PRESETS) {
    await page.locator(`[data-look="${id}"]`).click();
    await advance(page, 2);
    await page.keyboard.press('Backspace');
    await pour(page);
    await page.evaluate(() => (document.querySelector('#interface') as HTMLElement).style.setProperty('display', 'none'));
    await shoot(page, `preset-${id}`);
    await page.evaluate(() => (document.querySelector('#interface') as HTMLElement).style.removeProperty('display'));
  }
  await noErrors();
});

test('screenshots of six random looks', async ({ page }) => {
  test.setTimeout(120_000);
  const { noErrors } = await open(page, '&seed=7');
  await page.keyboard.press('h');
  await expect(notice(page)).toBeHidden({ timeout: 10_000 });
  for (let i = 1; i <= 6; i++) {
    await page.keyboard.press('d');
    await advance(page, 2);
    await page.keyboard.press('Backspace');
    await pour(page);
    await shoot(page, `random-${i}`);
  }
  await noErrors();
});
