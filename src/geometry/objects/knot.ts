// The twisted torus knot: centre line and tube mesh.

import type { ObjectMeshData } from '../../contracts/geometry';
import { loopFrames, resampleLoop } from '../mesh/curve';
import { add, scale, type Vec3 } from '../mesh/vec3';

export const TUBE_RADIUS = 0.138;
/** Scale that puts the outer side of the tube on the unit sphere. */
const SCALE = (1 - TUBE_RADIUS) / 1.5;

function knotPoint(t: number): Vec3 {
  const ring = (2 + Math.cos(3 * t)) / 2;
  return [SCALE * ring * Math.cos(2 * t), SCALE * ring * Math.sin(2 * t), (SCALE * Math.sin(3 * t)) / 2];
}

/** `count` points at equal arc length on the closed centre line, without a repeated last point. */
export function knotCentreLine(count: number): Vec3[] {
  return resampleLoop(Array.from({ length: 8192 }, (_, i) => knotPoint((i / 8192) * 2 * Math.PI)), count);
}

/** A closed tube without duplicated vertices. Triangles are wound so that they face outward. */
export function buildKnot(rings = 512, sides = 48): ObjectMeshData {
  const centres = knotCentreLine(rings);
  const frames = loopFrames(centres);
  const positions = new Float32Array(rings * sides * 3);
  const normals = new Float32Array(rings * sides * 3);
  const indices = new Uint32Array(rings * sides * 6);
  for (let j = 0; j < rings; j++) {
    const { normal, binormal } = frames[j]!;
    for (let i = 0; i < sides; i++) {
      const angle = (i / sides) * 2 * Math.PI;
      const out = add(scale(normal, Math.cos(angle)), scale(binormal, Math.sin(angle)));
      const vertex = j * sides + i;
      normals.set(out, vertex * 3);
      positions.set(add(centres[j]!, scale(out, TUBE_RADIUS)), vertex * 3);
      const right = j * sides + ((i + 1) % sides);
      const up = ((j + 1) % rings) * sides + i;
      const both = ((j + 1) % rings) * sides + ((i + 1) % sides);
      indices.set([vertex, right, both, vertex, both, up], vertex * 6);
    }
  }
  return {
    positions, normals, indices,
    topology: { kind: 'tube', centreLine: new Float32Array(centres.flat()), radius: TUBE_RADIUS },
  };
}
