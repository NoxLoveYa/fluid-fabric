// The dragon and the koi in the app, on both backends: their fabric rests, stays outside them and catches the ink.

import { expect, test, type Page } from '@playwright/test';
import { BufferAttribute, BufferGeometry, DoubleSide, PerspectiveCamera, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { PointerPhase } from '../../src/contracts/simulation';
import type { UiTool } from '../../src/contracts/testHook';
import { buildObject } from '../../src/geometry';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

/** Where the camera that the stage starts with shows a point of the scene, as fractions of the canvas. */
function onScreen(point: Vector3): { x: number; y: number } {
  const camera = new PerspectiveCamera(40, 1280 / 720, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const { x, y } = point.clone().project(camera);
  return { x: (x + 1) / 2, y: (1 - y) / 2 };
}

const advance = (page: Page, frames: number) => page.evaluate((n) => window.__fluidFabric!.advance(n), frames);
const send = (page: Page, tool: UiTool, phase: PointerPhase, point: Vector3) => page.evaluate(([t, sample]) => {
  window.__fluidFabric!.setTool(t);
  window.__fluidFabric!.pointer(sample);
}, [tool, { phase, ...onScreen(point) }] as const);

async function fabric(page: Page): Promise<Vector3[]> {
  const values = await page.evaluate(async () => Array.from(await window.__fluidFabric!.simulation.readback('fabric.position')));
  return Array.from({ length: values.length / 4 }, (_, v) => new Vector3().fromArray(values, v * 4));
}

const farthestMove = (from: readonly Vector3[], to: readonly Vector3[]) =>
  from.reduce((most, point, v) => Math.max(most, point.distanceTo(to[v]!)), 0);

/** How deep the deepest vertex is inside the object, measured against its triangles. */
function deepest(surface: MeshBVH, vertices: readonly Vector3[]): number {
  const upward = new Vector3(0.5411, 0.6513, 0.5319).normalize();
  const target = { point: new Vector3(), distance: 0, faceIndex: 0 };
  let worst = 0;
  for (const vertex of vertices) {
    surface.closestPointToPoint(vertex, target);
    if (target.distance <= worst) continue;
    // Signed crossings, so that overlapping parts of the object count as inside.
    const crossings = surface.raycast(new Ray(vertex, upward), DoubleSide)
      .reduce((sum, hit) => sum + Math.sign(hit.face!.normal.dot(upward)), 0);
    if (crossings > 0) worst = target.distance;
  }
  return worst;
}

/** The vertex away from the hems that is farthest along the direction. */
function outermost(vertices: readonly Vector3[], way: Vector3): Vector3 {
  const edge = Math.floor(vertices.length * 0.15);
  return vertices.slice(edge, -edge).reduce((best, point) => (point.dot(way) > best.dot(way) ? point : best));
}

for (const kind of ['dragon', 'koi'] as const) {
  for (const backend of ['webgpu', 'webgl2'] as const) {
    test(`the ${kind} holds its fabric and catches ink on ${backend}`, async ({ page }) => {
      test.setTimeout(120_000);
      const object = await buildObject({ kind });
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(object.positions, 3));
      geometry.setIndex(new BufferAttribute(object.indices, 1));
      const surface = new MeshBVH(geometry);

      const errors = collectErrors(page);
      await page.goto(`${server.url}?test=1&backend=${backend}`);
      await page.waitForFunction(() => window.__fluidFabric !== undefined);
      await page.evaluate(() => window.__fluidFabric!.ready);
      expect(await page.evaluate(() => window.__fluidFabric!.backend)).toBe(backend);
      await page.evaluate((value) => window.__fluidFabric!.patchSettings({ 'object.kind': value }), kind);
      await advance(page, 120);

      const rest = await fabric(page);
      expect(deepest(surface, rest), 'depth at rest').toBeLessThanOrEqual(0.005);
      await advance(page, 60);
      expect(farthestMove(rest, await fabric(page)), 'movement at rest').toBeLessThan(0.005);

      const from = outermost(rest, new Vector3(0, 0, 1));
      const way = new Vector3(0.1, 0.1, 0.25);
      await send(page, 'grab', 'down', from);
      await advance(page, 1);
      for (let i = 1; i <= 20; i++) {
        await send(page, 'grab', 'move', from.clone().addScaledVector(way, i / 20));
        await advance(page, 1);
      }
      await advance(page, 20);
      expect(farthestMove(rest, await fabric(page)), 'pull').toBeGreaterThan(0.05);
      await send(page, 'grab', 'up', from.clone().add(way));
      await advance(page, 150);
      const released = await fabric(page);
      expect(deepest(surface, released), 'depth after a pull').toBeLessThanOrEqual(0.005);
      expect(farthestMove(rest, released), 'from rest after a pull').toBeLessThan(0.03);

      const top = outermost(released, new Vector3(0, 1, 0));
      await send(page, 'pour', 'down', top);
      await advance(page, 150);
      await send(page, 'pour', 'up', top);
      const caught = await page.evaluate(async () => {
        const contact = await window.__fluidFabric!.simulation.readback('fluid.contact');
        let touching = 0;
        for (let i = 0; i < contact.length; i += 4) if (contact[i + 1]! > 0 || contact[i + 2]! > 0) touching++;
        return touching;
      });
      expect(caught, 'particles on the fabric or the object').toBeGreaterThan(200);
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    });
  }
}
