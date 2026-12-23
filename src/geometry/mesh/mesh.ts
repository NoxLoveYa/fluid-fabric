// Operations on indexed triangle meshes.

import { cross, dot, read, sub, type Vec3 } from './vec3';

export interface TriangleMesh {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
}

/**
 * A closed surface through rings that all have the same number of points, with one point closing each end.
 * The points of a ring run counter-clockwise when seen against the direction from start to end; the triangles
 * then face outward. Several of these can be joined with `merge`.
 */
export function loft(rings: readonly (readonly Vec3[])[], start: Vec3, end: Vec3): TriangleMesh {
  const sides = rings[0]!.length;
  const count = rings.length * sides + 2;
  const positions = new Float32Array(count * 3);
  rings.forEach((ring, j) => ring.forEach((point, i) => positions.set(point, (j * sides + i) * 3)));
  positions.set(start, (count - 2) * 3);
  positions.set(end, (count - 1) * 3);
  const indices: number[] = [];
  for (let i = 0; i < sides; i++) {
    const right = (i + 1) % sides;
    const top = (rings.length - 1) * sides;
    indices.push(count - 2, right, i, count - 1, top + i, top + right);
    for (let j = 0; j + 1 < rings.length; j++) {
      const a = j * sides + i;
      const b = j * sides + right;
      indices.push(a, b, b + sides, a, b + sides, a + sides);
    }
  }
  return { positions, indices: new Uint32Array(indices) };
}

export function merge(meshes: readonly TriangleMesh[]): TriangleMesh {
  const positions = new Float32Array(meshes.reduce((sum, m) => sum + m.positions.length, 0));
  const indices = new Uint32Array(meshes.reduce((sum, m) => sum + m.indices.length, 0));
  let vertex = 0;
  let index = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, vertex * 3);
    for (const value of mesh.indices) indices[index++] = value + vertex;
    vertex += mesh.positions.length / 3;
  }
  return { positions, indices };
}

/** Area-weighted vertex normals. */
export function vertexNormals({ positions, indices }: TriangleMesh): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = read(positions, indices[t]!);
    const face = cross(sub(read(positions, indices[t + 1]!), a), sub(read(positions, indices[t + 2]!), a));
    for (let k = 0; k < 3; k++) {
      const at = indices[t + k]! * 3;
      for (let axis = 0; axis < 3; axis++) normals[at + axis]! += face[axis]!;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const size = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!) || 1;
    for (let axis = 0; axis < 3; axis++) normals[i + axis]! /= size;
  }
  return normals;
}

export function bounds(positions: ArrayLike<number>): { low: Vec3; high: Vec3 } {
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    low[i % 3] = Math.min(low[i % 3]!, positions[i]!);
    high[i % 3] = Math.max(high[i % 3]!, positions[i]!);
  }
  return { low, high };
}

/**
 * Centres the bounding box on the origin and scales so that the farthest vertex is at `radius`.
 * Changes the array and returns it. A mesh without any extent is left unscaled.
 */
export function fit(positions: Float32Array, radius: number): Float32Array {
  const { low, high } = bounds(positions);
  const centre = low.map((value, k) => (value + high[k]!) / 2);
  let farthest = 0;
  for (let i = 0; i < positions.length; i += 3) {
    farthest = Math.max(farthest, Math.hypot(positions[i]! - centre[0]!, positions[i + 1]! - centre[1]!, positions[i + 2]! - centre[2]!));
  }
  const factor = farthest > 0 ? radius / farthest : 1;
  for (let i = 0; i < positions.length; i++) positions[i] = (positions[i]! - centre[i % 3]!) * factor;
  return positions;
}

/** For each vertex, the number of its place: vertices at equal places get the same one. */
export function weld(positions: Float32Array): Uint32Array {
  const places = new Map<string, number>();
  return Uint32Array.from({ length: positions.length / 3 }, (_, v) => {
    const key = read(positions, v).map((x) => Math.round(x * 1e5)).join();
    const place = places.get(key) ?? places.size;
    places.set(key, place);
    return place;
  });
}

/** One end of every edge that only one triangle has, for indices of welded places. None on a closed surface. */
export function rim(indices: Uint32Array): number[] {
  const size = indices.reduce((most, place) => Math.max(most, place), 0) + 1;
  const edges = new Map<number, number>();
  for (let t = 0; t < indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = indices[t + k]!, b = indices[t + ((k + 1) % 3)]!;
      if (a === b) continue;
      const key = Math.min(a, b) * size + Math.max(a, b);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  return [...edges].filter(([, uses]) => uses === 1).map(([key]) => key % size);
}

/**
 * Looks at the surface with vertices at equal places joined into one: whether every edge has at least two triangles,
 * and the enclosed volume, which is negative when the triangles of a closed surface face inward.
 */
export function inspect({ positions, indices }: TriangleMesh): { closed: boolean; volume: number } {
  const welded = weld(positions);
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    volume += dot(read(positions, indices[t]!), cross(read(positions, indices[t + 1]!), read(positions, indices[t + 2]!))) / 6;
  }
  return { closed: rim(indices.map((v) => welded[v]!)).length === 0, volume };
}
