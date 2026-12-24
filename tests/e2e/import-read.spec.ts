// Every import format in the production build, served from a sub-folder: read in the upload worker, shown by the app,
// without a request to another origin or for a texture. Set IMPORT_SHEET to a PNG path to keep the pictures.

import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { fbx, gltf } from '../unit/s1/importFiles';
import { box, glb } from '../unit/s1/testFiles';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer('/sub/folder/');
});
test.afterAll(async () => {
  await server?.close();
});

const fixture = (name: string) => readFileSync(new URL(`../fixtures/import/${name}`, import.meta.url));
const exact = (data: Buffer) => Uint8Array.from(data).buffer;

/** The same model in every format, by the label of its picture. */
const FORMATS: readonly (readonly [string, string, Buffer])[] = [
  ['GLB', 'model.glb', fixture('model.glb')],
  ['glTF', 'model.gltf', Buffer.from(gltf(exact(fixture('model.glb'))))],
  ['GLB Draco', 'draco.glb', fixture('model-draco.glb')],
  ['GLB Meshopt', 'meshopt.glb', fixture('model-meshopt.glb')],
  ['OBJ', 'model.obj', fixture('model.obj')],
  ['STL', 'model.stl', fixture('model.stl')],
  ['PLY', 'model.ply', fixture('model.ply')],
  ['FBX', 'model.fbx', fixture('model.fbx')],
];
/** Files that point to textures and other files elsewhere. */
const POINTING: readonly (readonly [string, Buffer])[] = [
  ['textured.fbx', Buffer.from(fbx(box(1, 2, 3)))],
  ['textured.glb', Buffer.from(glb([box(1, 1, 1)], {
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }], textures: [{ source: 0 }],
    images: [{ uri: 'http://example.invalid/picture.png' }],
  }))],
  ['textured.obj', Buffer.from('mtllib http://example.invalid/a.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')],
];

test('every format loads through the worker of the built app, from a sub-folder, with no other requests', async ({ page, context }, testInfo) => {
  test.setTimeout(180_000);
  const errors = collectErrors(page);
  const requests: string[] = [];
  context.on('request', (request) => requests.push(request.url()));
  let workerUrl = '';
  page.on('worker', (worker) => {
    if (worker.url().includes('upload.worker')) workerUrl = worker.url();
  });
  const start = async () => {
    await page.waitForFunction(() => window.__fluidFabric !== undefined);
    await page.evaluate(() => window.__fluidFabric!.ready);
  };
  await page.goto(`${server.url}?test=1&backend=webgl2`);
  await start();
  await page.locator('.toolbar .settings').click();
  await page.locator('[data-group="object"] summary').click();
  await page.getByRole('button', { name: 'Import a model' }).click();
  await page.getByLabel('Choose a model').setInputFiles({ name: 'model.glb', mimeType: 'model/gltf-binary', buffer: fixture('model.glb') });
  await expect.poll(() => workerUrl).toContain('/sub/folder/assets/');

  // The meshes, from the same worker file that the app starts.
  const files = [...FORMATS.map(([, name, data]) => [name, data] as const), ...POINTING];
  const meshes = await page.evaluate(({ workerUrl, files }) => Promise.all(files.map(([name, base64]) => new Promise<{
    name: string; triangles: number; size: number[]; error?: string;
  }>((resolve, reject) => {
    const worker = new Worker(workerUrl, { type: 'module' });
    worker.onerror = (event) => reject(new Error(`${name}: ${event.message}`));
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (!data.object) return resolve({ name: name!, triangles: 0, size: [], error: data.error });
      const { positions, indices } = data.object as { positions: Float32Array; indices: Uint32Array };
      const size = [0, 1, 2].map((k) => {
        const values = positions.filter((_, i) => i % 3 === k);
        return values.reduce((a, b) => Math.max(a, b)) - values.reduce((a, b) => Math.min(a, b));
      });
      resolve({ name: name!, triangles: indices.length / 3, size });
    };
    worker.postMessage(new File([Uint8Array.from(atob(base64!), (c) => c.charCodeAt(0))], name!));
  }))), { workerUrl, files: files.map(([name, data]) => [name, data.toString('base64')]) });

  expect(meshes.filter((mesh) => mesh.error !== undefined)).toEqual([]);
  const [first] = meshes;
  expect(first!.triangles).toBeGreaterThan(1000);
  for (const mesh of meshes.slice(0, FORMATS.length)) {
    expect(mesh.triangles, mesh.name).toBe(first!.triangles);
    mesh.size.forEach((value, k) => expect(value, `${mesh.name} axis ${k}`).toBeCloseTo(first!.size[k]!, 2));
  }

  // Each format as the app shows it. The app opens the file that it kept from the last visit, whatever its format.
  const pictures: (readonly [string, string])[] = [];
  for (const [label, name, data] of FORMATS) {
    await page.evaluate(async ({ name, base64 }) => {
      const kept = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name);
      const database = await new Promise<IDBDatabase>((resolve) => {
        const opening = indexedDB.open('fluid-fabric', 1);
        opening.onsuccess = () => resolve(opening.result);
      });
      await new Promise((resolve) => {
        const transaction = database.transaction('assets', 'readwrite');
        transaction.objectStore('assets').put(kept, 'objectModel');
        transaction.oncomplete = resolve;
      });
      database.close();
    }, { name, base64: data.toString('base64') });
    await page.reload();
    await start();
    const picture = await page.evaluate(async () => {
      const app = window.__fluidFabric!;
      app.patchSettings({ 'object.kind': 'sphere' });
      app.patchSettings({ 'object.kind': 'upload' });
      app.setCamera([2.2, 1.6, 3], [0, 0, 0]);
      await app.advance(2);
      return app.capture();
    });
    expect(await page.evaluate(() => window.__fluidFabric!.getSettings()['object.kind']), label).toBe('upload');
    pictures.push([label, picture]);
  }

  const sheet = await page.evaluate(async (pictures) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1600, height: 500 });
    const draw = canvas.getContext('2d')!;
    for (const [i, [label, url]] of pictures.entries()) {
      const image = Object.assign(new Image(), { src: url! });
      await image.decode();
      const [x, y] = [(i % 4) * 400, Math.floor(i / 4) * 250];
      // The middle of the picture, where the model is.
      const height = image.height * 0.8;
      draw.drawImage(image, (image.width - height * 1.6) / 2, image.height * 0.1, height * 1.6, height, x, y, 400, 250);
      draw.fillStyle = '#000';
      draw.fillRect(x, y, 130, 28);
      draw.fillStyle = '#fff';
      draw.font = '18px sans-serif';
      draw.fillText(label!, x + 8, y + 20);
    }
    return canvas.toDataURL('image/png');
  }, pictures);
  writeFileSync(process.env['IMPORT_SHEET'] ?? testInfo.outputPath('import-formats.png'), Buffer.from(sheet.split(',')[1]!, 'base64'));

  // The decoder files were asked for, so the requests of workers are seen here.
  expect(requests.filter((url) => /draco_(decoder|wasm_wrapper)-/.test(url)).length).toBeGreaterThanOrEqual(2);
  const own = new URL(server.url);
  expect(requests.filter((url) => !/^(blob|data):/.test(url) && !url.startsWith(`${own.origin}${own.pathname}`))).toEqual([]);
  expect(requests.filter((url) => /picture\.png|\.mtl|example\.invalid/.test(url))).toEqual([]);
  expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
});
