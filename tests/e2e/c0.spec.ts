// The app shell with the stub simulation on both backends.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { PerspectiveCamera, Vector3 } from 'three';
import type { PointerPhase, ReadbackSource, SimEvents } from '../../src/contracts/simulation';
import type { UiTool } from '../../src/contracts/testHook';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/c0/', import.meta.url));
const EVENTS: readonly (keyof SimEvents)[] = ['tear', 'undoDepth', 'pointerHit', 'stats', 'outputsChanged', 'error'];

type World = readonly [number, number, number];
/** On the outer right strand of the knot, which faces the camera. */
const STRAND: World = [0.75, 0.1, 0.2];

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

async function open(page: Page, backend: 'webgpu' | 'webgl2', more = '') {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&sim=stub&backend=${backend}${more}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  const found = await page.evaluate(async () => {
    const hook = window.__fluidFabric!;
    await hook.ready;
    return { backend: hook.backend, adapter: hook.adapter };
  });
  expect(found.backend).toBe(backend);
  if (backend === 'webgpu') expect(found.adapter.isFallback, 'software adapter').toBe(false);
  return {
    async noErrors(expected?: RegExp) {
      const all = [...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))];
      expect(all.filter((message) => !expected?.test(message))).toEqual([]);
    },
  };
}

/** Where the camera that the stage starts with shows a point of the scene, as fractions of the canvas. */
function onScreen(point: World): { x: number; y: number } {
  const camera = new PerspectiveCamera(40, 1280 / 720, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const { x, y } = new Vector3(...point).project(camera);
  return { x: (x + 1) / 2, y: (1 - y) / 2 };
}

const advance = (page: Page, frames: number) => page.evaluate((n) => window.__fluidFabric!.advance(n), frames);
const send = (page: Page, tool: UiTool, phase: PointerPhase, point: World) => page.evaluate(([t, sample]) => {
  window.__fluidFabric!.setTool(t);
  window.__fluidFabric!.pointer(sample);
}, [tool, { phase, ...onScreen(point) }] as const);

/** Presses at the first point and moves to the last one, one frame at a time. The pointer stays down. */
async function drag(page: Page, tool: UiTool, frames: number, from: World, to: World): Promise<void> {
  await send(page, tool, 'down', from);
  await advance(page, 1);
  for (let i = 1; i <= frames; i++) {
    await send(page, tool, 'move', from.map((value, k) => value + ((to[k]! - value) * i) / frames) as unknown as World);
    await advance(page, 1);
  }
}

async function shoot(page: Page, name: string): Promise<void> {
  const url = await page.evaluate(() => window.__fluidFabric!.capture());
  const png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 720]);
  await mkdir(SHOTS, { recursive: true });
  await writeFile(`${SHOTS}${name}.png`, png);
}

const stats = (page: Page) => page.evaluate(() => window.__fluidFabric!.simulation.stats);

/** Length and share of finite numbers of every readback, with the lengths that the outputs promise. */
const readAll = (page: Page) => page.evaluate(async () => {
  const { simulation } = window.__fluidFabric!;
  const { fabric, fluid, objectFilm } = simulation.outputs;
  const values = ({ image }: { image: unknown }, channels = 4) => {
    const { width, height, depth = 1 } = image as { width: number; height: number; depth?: number };
    return width * height * depth * channels;
  };
  const lengths: Record<ReadbackSource, number> = {
    'fabric.position': fabric.vertexCount * 4, 'fabric.normal': fabric.vertexCount * 4, 'fabric.strain': fabric.vertexCount * 4,
    'fabric.cellMap': fabric.cells[0] * fabric.cells[1] * 4,
    'fabric.stainMap': values(fabric.stainMap), 'fabric.filmMap': values(fabric.filmMap), 'fabric.moistureMap': values(fabric.moistureMap, 2),
    'fluid.position': fluid.count * 4, 'fluid.axis': fluid.count * 4, 'fluid.velocity': fluid.count * 4, 'fluid.contact': fluid.count * 4,
    objectFilm: values(objectFilm.map),
  };
  return Promise.all((Object.entries(lengths) as [ReadbackSource, number][]).map(async ([source, expected]) => {
    const read = await simulation.readback(source);
    return { source, expected, length: read.length, finite: read.every(Number.isFinite), used: read.some((v) => v !== 0) };
  }));
});

for (const backend of ['webgpu', 'webgl2'] as const) {
  test.describe(backend, () => {
    test('pours, grabs, cuts and undoes', async ({ page }) => {
      const { noErrors } = await open(page, backend);

      // From above the top of the knot, and a little to the side in the course of the pour.
      await drag(page, 'pour', 120, [-0.1, 0.95, 0], [0.25, 0.95, 0]);
      expect((await stats(page)).liveParticles).toBeGreaterThan(100);
      await shoot(page, backend === 'webgpu' ? 'stub-pour' : 'stub-webgl2');
      for (const { source, expected, length, finite, used } of await readAll(page)) {
        expect(length, source).toBe(expected);
        expect(finite, source).toBe(true);
        expect(used, source).toBe(true);
      }
      await send(page, 'pour', 'up', [0.25, 0.95, 0]);

      await drag(page, 'grab', 30, STRAND, [1.2, 0.25, 0.2]);
      const strain = await page.evaluate(async () => (await window.__fluidFabric!.simulation.readback('fabric.strain'))
        .reduce((most, value) => Math.max(most, value), 0));
      expect(strain).toBeGreaterThan(1.5);
      expect((await stats(page)).tornCells).toBe(0);
      if (backend === 'webgpu') await shoot(page, 'stub-grab');
      await send(page, 'grab', 'up', [1.2, 0.25, 0.2]);
      await advance(page, 60);

      await drag(page, 'cut', 20, [0.55, 0.3, 0.2], [1, -0.1, 0.2]);
      await send(page, 'cut', 'up', [1, -0.1, 0.2]);
      await advance(page, 20);
      expect((await stats(page)).tornCells).toBeGreaterThan(3);
      if (backend === 'webgpu') await shoot(page, 'stub-cut');

      await page.evaluate(() => window.__fluidFabric!.simulation.dispatch({ type: 'undoTear' }));
      await advance(page, 1);
      expect((await stats(page)).tornCells).toBe(0);
      await noErrors();
    });

    test('sends every event type, and draws new outputs', async ({ page }) => {
      const { noErrors } = await open(page, backend, '&simError=unstable&simMs=4');
      await expect(page.locator('#notice')).toContainText('unstable');
      // The first simulation sent its error before anything could listen. A restart makes a new one, on both backends.
      await page.evaluate(() => void document.querySelector('canvas')!.dispatchEvent(new Event('webglcontextlost')));
      await page.getByRole('button', { name: 'Start again' }).click();
      await page.evaluate(async (names) => {
        const hook = window.__fluidFabric!;
        const seen = new Set<string>();
        Object.assign(window, { seen });
        // capture() waits for the restart without a step.
        await hook.capture();
        for (const name of names) hook.simulation.on(name, () => seen.add(name));
      }, EVENTS);
      await drag(page, 'cut', 20, [0.55, 0.3, 0.2], [1, -0.1, 0.2]);
      const generation = await page.evaluate(async () => {
        const { simulation } = window.__fluidFabric!;
        const positions = new Float32Array([0.5, 0, 0, -0.5, 0, 0, 0, 0.9, 0, 0, -0.9, 0, 0, 0, 0.6, 0, 0, -0.6]);
        await simulation.loadObject({
          positions, normals: positions.map(Math.sign), topology: { kind: 'sleeve', axis: 'y' },
          indices: new Uint32Array([0, 2, 4, 4, 2, 1, 1, 2, 5, 5, 2, 0, 4, 3, 0, 1, 3, 4, 5, 3, 1, 0, 3, 5]),
        });
        return simulation.outputs.generation;
      });
      expect(generation).toBe(2);
      await advance(page, 20);
      expect(await page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen].sort()))
        .toEqual([...EVENTS].sort());
      expect((await stats(page)).gpuMsPerTick?.total).toBe(4);
      // three.js reports the loss that this test makes up.
      await noErrors(/WebGL Device Lost/);
    });

    test('changes the tier and the weave', async ({ page }) => {
      const { noErrors } = await open(page, backend);
      const changed = await page.evaluate(async () => {
        const hook = window.__fluidFabric!;
        const before = hook.simulation;
        hook.patchSettings({ 'quality.tier': 'low', 'fabric.color': '#3355aa' });
        await hook.advance(2);
        return { replaced: hook.simulation !== before, color: hook.getSettings()['fabric.color'] };
      });
      // WebGL2 has one tier only, so the choice keeps the simulation there.
      expect(changed).toEqual({ replaced: backend === 'webgpu', color: '#3355aa' });
      await page.evaluate(() => window.__fluidFabric!.patchSettings({ 'fabric.type': 'lace' }));
      await advance(page, 2);
      await expect(page.locator('#notice')).toBeHidden();
      const time = await page.evaluate(() => window.__fluidFabric!.renderGpuMs());
      if (backend === 'webgpu') expect(time).toBeGreaterThan(0);
      await noErrors();
    });
  });
}

// Without sim=stub the WebGL2 backend runs the CPU fabric (part S7a; tests/e2e/s7.spec.ts looks closer).
test('runs the CPU fabric on WebGL2', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&backend=webgl2`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);
  await advance(page, 5);
  expect(await page.evaluate(() => window.__fluidFabric!.simulation.kind)).toBe('cpu');
  await expect(page.locator('#notice')).toBeHidden();
  expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
});
