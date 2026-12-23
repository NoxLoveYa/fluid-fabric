// Part S7e: the net of the lite grid stays over the thin ends of the balloon dog.

import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../../src/contracts/simulation';
import { vertexNormals } from '../../../src/geometry/mesh/mesh';
import { pickFabric } from '../../../src/simCpu/fabric/pick';
import { thinEnds } from '../../../src/simCpu/fabric/thinEnds';
import { meshOf } from '../s1/meshes';
import { restStateOf, Scene } from './scene';

/** A flat thread across a round part cuts this far into it. More than that and the part sticks out of the net. */
const SAGITTA = 0.015;
/** How far from a tip its surface is looked at. */
const CAP = 0.1;
/** Where the search for a tip starts from: the ears, then the feet. Nose and tail stick out of the open hems. */
const TOWARD: readonly Vec3[] = [[0.3, 1, -0.3], [0.3, 1, 0.3], [0.4, -1, -0.3], [0.4, -1, 0.3], [-0.5, -1, -0.3], [-0.5, -1, 0.3]];

const far = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Points of the object's surface around each tip, with their outward normals. */
async function caps(): Promise<{ tip: Vec3; points: { at: Vec3; normal: Vec3 }[] }[]> {
  const mesh = await meshOf('balloonDog');
  const normals = vertexNormals(mesh);
  const points = Array.from({ length: mesh.positions.length / 3 }, (_, v) => ({
    at: [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!] as Vec3,
    normal: [normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!] as Vec3,
  }));
  return TOWARD.map((way) => {
    // The farthest point in that direction on its own side of the object, both along it and across.
    const side = points.filter(({ at }) => at[0] * way[0] > 0 && at[2] * way[2] > 0);
    const reach = ({ at }: { at: Vec3 }) => at[1] * way[1];
    const tip = side.reduce((best, point) => (reach(point) > reach(best) ? point : best)).at;
    return { tip, points: points.filter(({ at }, v) => v % 9 === 0 && far(at, tip) < CAP) };
  });
}

/** For each tip, how many of its points stick out of the net. */
async function bare(scene: Scene): Promise<number[]> {
  return (await caps()).map(({ points }) => points.filter(({ at, normal }) => {
    const hit = pickFabric(scene.world.fabric, {
      origin: [at[0] + normal[0] * 0.15, at[1] + normal[1] * 0.15, at[2] + normal[2] * 0.15],
      direction: [-normal[0], -normal[1], -normal[2]], atRest: false,
    });
    return !hit || hit.distance > 0.15 + SAGITTA;
  }).length);
}

describe('CPU fabric over thin ends', () => {
  it('covers every ear and foot of the balloon dog, at rest and after a pull and release', async () => {
    const scene = await Scene.of('balloonDog');
    scene.run(30);
    const covered = TOWARD.map(() => 0);
    expect(await bare(scene)).toEqual(covered);

    for (const { tip } of (await caps()).slice(0, 2)) {
      let vertex = 0;
      for (let v = 1; v < scene.world.fabric.count; v++) if (far(scene.vertex(v), tip) < far(scene.vertex(vertex), tip)) vertex = v;
      const normal = scene.world.fabric.homeNormal(vertex);
      const long = Math.hypot(normal[0], normal[1]);
      scene.grab({ vertex, normal, side: [-normal[1] / long, normal[0] / long, 0] }, 0.3, 40);
      scene.release();
    }
    scene.run(150);
    expect(scene.last.tornCells).toBe(0);
    expect(await bare(scene)).toEqual(covered);
  }, 120_000);

  it('holds nothing where the object has no thin end', async () => {
    for (const name of ['sphere', 'knot'] as const) {
      const { grid, field } = await restStateOf(name);
      expect(thinEnds(grid, field).includes(1)).toBe(false);
    }
  }, 120_000);
});
