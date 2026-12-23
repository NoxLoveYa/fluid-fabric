// The objects in the app with the stub simulation, and pictures of them in the S1 viewer page.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { startViewerServer } from './s1/server';
import type { Shown, View } from './s1/viewer';
import { openObj, watertightGlb } from '../unit/s1/testFiles';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s1/', import.meta.url));

test.describe('app with the stub simulation', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startProductionServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });

  test('loads every object without errors', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(`${server.url}?test=1&sim=stub`);
    await page.waitForFunction(() => window.__fluidFabric !== undefined);
    await page.evaluate(() => window.__fluidFabric!.ready);
    // The knot comes last, so that it is loaded anew and not only kept from the start.
    for (const kind of ['sphere', 'vase', 'balloonDog', 'statue', 'knot'] as const) {
      await page.evaluate(async (k) => {
        window.__fluidFabric!.patchSettings({ 'object.kind': k });
        await window.__fluidFabric!.advance(3);
      }, kind);
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))], kind).toEqual([]);
      await expect(page.locator('#notice'), kind).toBeHidden();
    }
  });
});

test.describe('viewer', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startViewerServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });

  async function open(page: Page) {
    const errors = collectErrors(page);
    await page.goto(server.url);
    await page.waitForFunction(() => window.s1 !== undefined);
    expect(await page.evaluate(() => window.s1!.fallback), 'software adapter').toBe(false);
    return errors;
  }

  const objects: [string, Shown][] = [
    ['knot', 'knot'], ['sphere', 'sphere'], ['vase', 'vase'], ['balloonDog', 'balloonDog'], ['statue', 'statue'],
    ['upload', { name: 'column.glb', bytes: [...new Uint8Array(watertightGlb())] }],
    ['upload-open', { name: 'bowl.obj', bytes: [...new TextEncoder().encode(openObj())] }],
  ];

  test('shows every object and an uploaded one', async ({ page }) => {
    const errors = await open(page);
    for (const [name, object] of objects) {
      for (const view of ['front', 'side', 'top'] as View[]) {
        await page.evaluate(([o, v]) => window.s1!.show(o, v), [object, view] as const);
        await shoot(page, view === 'front' ? `object-${name}` : `extra/${name}-${view}`);
      }
    }
    expect(errors).toEqual([]);
  });

  test('wraps every object in fabric, built in the worker', async ({ page }) => {
    // Every object is built twice in the worker, which takes a few seconds each time.
    test.setTimeout(180_000);
    const errors = await open(page);
    const times: string[] = [];
    for (const [name, object] of objects) {
      await page.evaluate((o) => window.s1!.show(o, 'front'), object);
      for (const tier of ['lite', 'high'] as const) {
        const built = await page.evaluate((t) => window.s1!.wrap(t), tier);
        times.push(`TIME ${name} ${tier}: field ${built.field.toFixed(0)} ms, grid ${built.grid.toFixed(0)} ms, ${built.vertices} vertices`);
      }
      await shoot(page, `fabric/${name}`);
      await page.evaluate(() => window.s1!.look('side'));
      await shoot(page, `fabric/${name}-side`);
    }
    console.log(times.join('\n'));
    expect(errors).toEqual([]);
  });

  test('shows the five weave tiles', async ({ page }) => {
    const errors = await open(page);
    await save('weave-tiles', await page.evaluate(() => window.s1!.tiles()));
    expect(errors).toEqual([]);
  });

  async function shoot(page: Page, name: string): Promise<void> {
    await save(name, await page.evaluate(() => window.s1!.capture()));
  }

  async function save(name: string, url: string): Promise<void> {
    const png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 720]);
    await mkdir(`${SHOTS}extra`, { recursive: true });
    await mkdir(`${SHOTS}fabric`, { recursive: true });
    await writeFile(`${SHOTS}${name}.png`, png);
  }
});
