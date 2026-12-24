// Solids with flat faces and fine rounded edges, for crystals and rocks.

import { add, cross, dot, normalize, scale, sub, type Vec3 } from './vec3';
import type { TriangleMesh } from './mesh';

/** The solid side is where dot(normal, p) is less than offset. */
export interface Plane {
  readonly normal: Vec3;
  readonly offset: number;
}
export interface ShadedMesh extends TriangleMesh {
  readonly normals: Float32Array;
}

/**
 * The convex solid between planes of which no four meet in one point. It is first made smaller by `bevel`, then every
 * face moves back out, and strips and corners close the gaps. Each vertex has the normal of its face, so the faces are
 * shaded flat and the strips between them as if they were round.
 */
export function facetedSolid(planes: readonly Plane[], bevel: number): ShadedMesh {
  const corners: { point: Vec3; faces: [number, number, number] }[] = [];
  const inner = planes.map(({ normal, offset }) => ({ normal, offset: offset - bevel }));
  inner.forEach((a, i) => inner.slice(i + 1).forEach((b, m) => inner.slice(i + m + 2).forEach((c, n) => {
    const bc = cross(b.normal, c.normal);
    const determinant = dot(a.normal, bc);
    if (Math.abs(determinant) < 1e-6) return;
    const point = scale(add(add(scale(bc, a.offset), scale(cross(c.normal, a.normal), b.offset)), scale(cross(a.normal, b.normal), c.offset)), 1 / determinant);
    if (inner.every(({ normal, offset }) => dot(normal, point) <= offset + 1e-9)) corners.push({ point, faces: [i, i + m + 1, i + m + n + 2] });
  })));

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  /** The vertex that a face has at a corner. */
  const vertices = new Map<string, number>();
  const polygons = planes.map(({ normal }, face) => {
    const around = corners.flatMap(({ point, faces }, corner) => (faces.includes(face) ? [{ point, corner }] : []));
    if (around.length < 3) return [];
    const middle = scale(around.reduce<Vec3>((sum, { point }) => add(sum, point), [0, 0, 0]), 1 / around.length);
    const u = normalize(sub(around[0]!.point, middle));
    const v = cross(normal, u);
    const angle = ({ point }: { point: Vec3 }) => Math.atan2(dot(sub(point, middle), v), dot(sub(point, middle), u));
    around.sort((a, b) => angle(a) - angle(b));
    return around.map(({ point, corner }) => {
      vertices.set(`${face} ${corner}`, positions.length / 3);
      positions.push(...add(point, scale(normal, bevel)));
      normals.push(...normal);
      return corner;
    });
  });
  const at = (face: number, corner: number) => vertices.get(`${face} ${corner}`)!;
  polygons.forEach((polygon, face) => polygon.forEach((corner, k) => {
    if (k > 1) indices.push(at(face, polygon[0]!), at(face, polygon[k - 1]!), at(face, corner));
    // The strip along the edge from this corner to the next one. The other face of the edge runs along it the other way.
    const next = polygon[(k + 1) % polygon.length]!;
    const other = corners[corner]!.faces.find((f) => f !== face && corners[next]!.faces.includes(f))!;
    if (face < other) indices.push(at(face, next), at(face, corner), at(other, corner), at(face, next), at(other, corner), at(other, next));
  }));
  corners.forEach(({ faces: [i, j, k] }, corner) => {
    const turned = dot(cross(planes[i]!.normal, planes[j]!.normal), planes[k]!.normal) < 0;
    indices.push(at(i, corner), at(turned ? k : j, corner), at(turned ? j : k, corner));
  });
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}
