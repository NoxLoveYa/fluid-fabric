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
import { box, file, glb } from '../s1/testFiles';

const STEPS = 6;
const settings = defaultSettings();
const FRAME: WorldFrame = {
  ticks: 2, seconds: 1 / 60, timeScale: 1, gravity: [0, -settings['world.gravity'], 0], cameraForward: [0, 0, -1],
  pointers: [], iterations: 1,
};

describe.each([['cube', box(0.5, 0.5, 0.5)], ['long box', box(0.3, 1, 0.3)]] as const)('the fabric on a %s', (_, shape) => {
  it('lies over the sharp edges and stays still there', async () => {
    const spec = TIER_SPECS.lite;
    const mesh = await buildUpload(file('box.glb', glb([shape])));
    const field = buildDistanceField(mesh, spec.sdfResolution);
    const grid = buildFabricGrid(mesh, field, spec.sleeveGrid);
    const world = new CpuWorld({ field, grid, milliseconds: { field: 0, grid: 0 } }, settings, 'lite', 1);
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
