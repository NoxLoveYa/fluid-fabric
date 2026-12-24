// The settled net on the sharp edges of a box. Its threads are what is seen, so the drawn triangles are sampled inside
// too, and against the box itself: the distance field rounds the edges.

import { describe, expect, it } from 'vitest';
import { TIER_SPECS } from '../../../src/contracts/quality';
import { defaultSettings } from '../../../src/contracts/settings';
import { buildDistanceField } from '../../../src/geometry/distanceField';
import { buildFabricGrid, gridTriangles } from '../../../src/geometry/fabricGrid';
import { bounds } from '../../../src/geometry/mesh/mesh';
import { buildUpload } from '../../../src/geometry/upload/upload';
import { CpuWorld, type WorldFrame } from '../../../src/simCpu/world';
import type { Vec3 } from '../../../src/contracts/simulation';
import { box, file, glb } from '../s1/testFiles';
import { Scene } from './scene';

const STEPS = 6;
const settings = defaultSettings();
const FRAME: WorldFrame = {
  ticks: 2, seconds: 1 / 60, timeScale: 1, gravity: [0, -settings['world.gravity'], 0], cameraForward: [0, 0, -1],
  pointers: [], iterations: 1,
};

async function onBox(shape: ReturnType<typeof box>) {
  const spec = TIER_SPECS.lite;
  const mesh = await buildUpload(file('box.glb', glb([shape])));
  const field = buildDistanceField(mesh, spec.sdfResolution);
  const grid = buildFabricGrid(mesh, field, spec.sleeveGrid);
  return { mesh, grid, world: new CpuWorld({ field, grid, milliseconds: { field: 0, grid: 0 } }, settings, 'lite', 1) };
}

describe.each([['cube', box(0.5, 0.5, 0.5)], ['long box', box(0.3, 1, 0.3)]] as const)('the fabric on a %s', (_, shape) => {
  it('lies over the sharp edges and stays still there', async () => {
    const { mesh, grid, world } = await onBox(shape);
    for (let i = 0; i < 60; i++) world.frame(FRAME);

    const half = bounds(mesh.positions).high;
    const p = world.fabric.position;
    const triangles = gridTriangles(grid);
    let deepest = 0;
    for (let t = 0; t < triangles.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => triangles[t + k]! * 4) as [number, number, number];
      for (let i = 0; i <= STEPS; i++) {
        for (let j = 0; i + j <= STEPS; j++) {
          const depth = Math.min(...[0, 1, 2].map((k) =>
            half[k]! - Math.abs(p[a + k]! + ((p[b + k]! - p[a + k]!) * i + (p[c + k]! - p[a + k]!) * j) / STEPS)));
          deepest = Math.max(deepest, depth);
        }
      }
    }
    expect(deepest).toBeLessThan(0.002);

    const before = p.slice();
    world.frame(FRAME);
    expect(Math.max(...before.map((value, i) => Math.abs(p[i]! - value)))).toBeLessThan(1e-4);
  });
});

describe('the rise over sharp edges', () => {
  it('is left out where the threads across the edge are torn', async () => {
    const { world } = await onBox(box(0.5, 0.5, 0.5));
    world.frame(FRAME);
    const { raised, state, columns } = world.fabric as unknown as { raised: Float64Array; state: Uint32Array; columns: number };
    const most = raised.indexOf(Math.max(...raised));
    expect(raised[most]).toBeGreaterThan(0);
    const around = (v: number, step: number) => v - (v % columns) + ((v % columns) + step + columns) % columns;
    // The three threads that start at the vertex, and the three that end there.
    state[most]! |= 7;
    state[around(most, -1)]! |= 1;
    state[most - columns]! |= 2;
    state[around(most, -1) - columns]! |= 4;
    world.frame(FRAME);
    expect(raised[most]).toBe(0);
    expect(raised.some((rise) => rise > 0)).toBe(true);
  });

  it.each([
    ['a reset after a hard pull', { type: 'reset', scope: 'all' }],
    ['undo after a tear', { type: 'undoTear' }],
  ] as const)('leaves the net of the dragon where it was after %s', async (_, command) => {
    const scene = await Scene.of('dragon');
    scene.run(60);
    const { position, previous, count, state } = scene.world.fabric;
    if (command.type === 'undoTear') {
      const { vertex, normal, side } = scene.openVertex();
      const at = scene.vertex(vertex);
      const inward = normal.map((value) => -value) as unknown as Vec3;
      for (let i = -6; i <= 6; i++) {
        const to = at.map((value, k) => value + side[k]! * i * 0.018) as unknown as Vec3;
        scene.run(1, [scene.sample('cut', i === -6 ? 'down' : i === 6 ? 'up' : 'move', to, inward)]);
      }
      scene.run(30);
      expect(state.some((word) => word !== 0)).toBe(true);
    } else {
      for (let v = 0; v < count; v += 3) {
        position[v * 4]! += 0.1;
        previous[v * 4]! += 0.1;
      }
      scene.run(3);
    }
    scene.world.command(command);
    scene.run(command.type === 'reset' ? 60 : 150);
    // An undo lets the fabric find its own way back, and friction on the object leaves it a few thousandths off.
    expect(scene.farthestFromHome()).toBeLessThan(command.type === 'reset' ? 0.001 : 0.01);
  }, 120_000);
});
