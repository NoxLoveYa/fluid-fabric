// The crystal cluster, the seashell, the teapot and the star in the app, on both backends.

import { expect, test, type Page } from '@playwright/test';
import { BufferAttribute, BufferGeometry, DoubleSide, PerspectiveCamera, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { ObjectMeshData } from '../../src/contracts/geometry';
import type { PointerPhase } from '../../src/contracts/simulation';
import type { UiTool } from '../../src/contracts/testHook';
import { buildObject } from '../../src/geometry';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

type World = readonly [number, number, number];
/** Where the fabric is pulled, on a side that faces the camera, and where ink is poured, on top. */
const THINGS: readonly (readonly [kind: 'crystals' | 'seashell' | 'teapot' | 'star', side: World, top: World])[] = [
  ['crystals', [0.05, 0, 0.35], [-0.04, 0.72, 0.1]],
  ['seashell', [-0.15, 0.15, 0.35], [-0.02, 0.5, 0.25]],
  ['teapot', [0, -0.05, 0.6], [0.12, 0.45, 0.15]],
  ['star', [0, 0, 0.35], [0, 0.72, 0.05]],
];

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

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
const fabric = async (page: Page) =>
  new Float32Array(await page.evaluate(async () => Array.from(await window.__fluidFabric!.simulation.readback('fabric.position'))));
/** The points of a sleeve, and between them the middles of its cells and of their sides. */
function cloth(points: Float32Array, around: number): Float32Array {
  const samples = Array.from(points);
  for (let i = 0; i < points.length / 4 - around; i++) {
    const right = i % around === around - 1 ? i + 1 - around : i + 1;
    for (const other of [right, i + around, right + around]) for (let k = 0; k < 4; k++) samples.push((points[i * 4 + k]! + points[other * 4 + k]!) / 2);
  }
  return new Float32Array(samples);
}
/** How deep the deepest of the points is inside the object. Its parts overlap, so the ways in and out along a ray are counted. */
function depthIn({ positions, indices }: ObjectMeshData) {
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3)).setIndex(new BufferAttribute(indices.slice(), 1));
  const tree = new MeshBVH(geometry);
  const ray = new Ray(new Vector3(), new Vector3(0.36, 0.48, 0.8));
  return (points: Float32Array) => {
    let deepest = 0;
    for (let i = 0; i < points.length; i += 4) {
      ray.origin.fromArray(points, i);
      const layers = tree.raycast(ray, DoubleSide).reduce((sum, { face }) => sum + Math.sign(face!.normal.dot(ray.direction)), 0);
      if (layers > 0) deepest = Math.max(deepest, tree.closestPointToPoint(ray.origin)!.distance);
    }
    return deepest;
  };
}
/** Texels of the fabric and cells of the object with ink on them. */
const inked = (page: Page) => page.evaluate(async () => {
  const { simulation } = window.__fluidFabric!;
  const count = async (source: 'fabric.stainMap' | 'fabric.filmMap' | 'objectFilm') =>
    (await simulation.readback(source)).reduce((sum, value, i) => sum + (i % 4 === 3 && value > 1e-3 ? 1 : 0), 0);
  return { stain: await count('fabric.stainMap'), film: await count('fabric.filmMap'), object: await count('objectFilm') };
});

function farthest(a: Float32Array, b: Float32Array): number {
  let moved = 0;
  for (let i = 0; i < a.length; i += 4) moved = Math.max(moved, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!));
  return moved;
}

for (const backend of ['webgpu', 'webgl2'] as const) {
  test(`wears, drags and wets the four things on ${backend}`, async ({ page }) => {
    test.setTimeout(240_000);
    const errors = collectErrors(page);
    await page.goto(`${server.url}?test=1&backend=${backend}`);
    await page.waitForFunction(() => window.__fluidFabric !== undefined);
    await page.evaluate(() => window.__fluidFabric!.ready);
    expect(await page.evaluate(() => window.__fluidFabric!.backend)).toBe(backend);

    for (const [kind, side, top] of THINGS) {
      const depth = depthIn(await buildObject({ kind }));

      await page.evaluate((k) => window.__fluidFabric!.patchSettings({ 'object.kind': k }), kind);
      await advance(page, 60);
      const around = await page.evaluate(() => window.__fluidFabric!.simulation.outputs.fabric.cells[0]);
      const before = await fabric(page);
      await advance(page, 60);
      const rest = await fabric(page);
      const still = farthest(before, rest);
      const insideAtRest = [depth(rest), depth(cloth(rest, around))];

      await send(page, 'grab', 'down', side);
      const steps = 20;
      for (let i = 1; i <= steps; i++) {
        await send(page, 'grab', 'move', [side[0] + (0.3 * i) / steps, side[1] + (0.1 * i) / steps, side[2]]);
        await advance(page, 1);
      }
      const pulled = farthest(rest, await fabric(page));
      await send(page, 'grab', 'up', [side[0] + 0.3, side[1] + 0.1, side[2]]);
      await advance(page, 180);
      const released = await fabric(page);
      const insideAfter = [depth(released), depth(cloth(released, around))];

      const dry = await inked(page);
      await send(page, 'pour', 'down', top);
      await advance(page, 150);
      await send(page, 'pour', 'up', top);
      const wet = await inked(page);

      console.log(backend, kind, JSON.stringify({ still, insideAtRest, pulled, back: farthest(rest, released), insideAfter, dry, wet }));
      expect.soft(rest.every(Number.isFinite), `${kind}: finite`).toBe(true);
      expect.soft(still, `${kind}: movement in a second of rest`).toBeLessThan(0.002);
      // The coarse net of WebGL2 is raised over sharp edges. Between its points it still cuts a corner of the crystals,
      // by 0.004, and after a pull it may lie a little differently anywhere.
      const [atRest, afterPull] = backend === 'webgl2' ? [kind === 'crystals' ? 0.005 : 0.001, 0.005] : [0, 0];
      expect.soft(insideAtRest[0], `${kind}: points in the object at rest`).toBe(0);
      expect.soft(insideAtRest[1], `${kind}: fabric in the object at rest`).toBeLessThanOrEqual(atRest);
      expect.soft(pulled, `${kind}: pulled by`).toBeGreaterThan(0.1);
      expect.soft(insideAfter[0], `${kind}: points in the object after a pull`).toBe(0);
      expect.soft(insideAfter[1], `${kind}: fabric in the object after a pull`).toBeLessThanOrEqual(afterPull);
      expect.soft(dry, `${kind}: dry`).toEqual({ stain: 0, film: 0, object: 0 });
      expect.soft(wet.film + wet.object, `${kind}: wet`).toBeGreaterThan(100);
    }
    expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
  });
}
