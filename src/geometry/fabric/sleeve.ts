// Shapes the sleeve around an object: a membrane stretched over it, spaced evenly.

import { DoubleSide, Ray, Vector3 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import type { ObjectMeshData } from '../../contracts/geometry';
import { bounds } from '../mesh/mesh';
import { add, scale, type Vec3 } from '../mesh/vec3';
import { FABRIC_OFFSET } from './clearance';

/** How far beyond each end of the object the hems sit. */
const HEM_GAP = 0.015;
/** Sweeps of the over-relaxed solver on each grid; the shape stops changing well before this. */
const SWEEPS = 250;

/**
 * The sleeve as a radius for every place along the axis and direction around it: a taut membrane that may not go inside
 * the outermost surface of the object in that direction. So thin parts such as legs tent it and cannot poke through.
 */
export function stretchSleeve(mesh: ObjectMeshData, tree: MeshBVH, axisName: 'x' | 'y' | 'z', cu: number, cv: number): Float32Array<ArrayBuffer> {
  const axis = 'xyz'.indexOf(axisName);
  const first = (axis + 1) % 3;
  const second = (axis + 2) % 3;
  const { low, high } = bounds(mesh.positions);
  const [start, end] = [low[axis]!, high[axis]!];
  // The middle of the object at each end, so that the hems sit where the object stops.
  const ends = [start, end].map((at) => {
    const near: number[] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      if (Math.abs(mesh.positions[i + axis]! - at) < 0.08) near.push(mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!);
    }
    const box = bounds(near);
    return scale(add(box.low, box.high), 0.5);
  }) as [Vec3, Vec3];
  // Between the ends the axis runs through the middle of the whole object.
  const mean: Vec3 = [0, 0, 0];
  for (let i = 0; i < mesh.positions.length; i++) mean[i % 3] = mean[i % 3]! + mesh.positions[i]! / (mesh.positions.length / 3);
  const centre = (s: number, t: number, k: number) =>
    k === axis ? s : mean[k]! + (ends[0][k]! + (ends[1][k]! - ends[0][k]!) * t - mean[k]!) * (2 * t - 1) ** 4;

  let widest = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    widest = Math.max(widest, Math.hypot(mesh.positions[i + first]! - mean[first]!, mesh.positions[i + second]! - mean[second]!));
  }
  const narrowest = Math.min(0.19, Math.max(0.08, 0.3 * widest));
  // A hem goes around the whole of a flat end, such as the foot or the mouth of a vessel.
  const hems = ends.map((middle, e) => {
    let rim = 0;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      if (Math.abs(mesh.positions[i + axis]! - (e === 0 ? start : end)) > 0.02) continue;
      rim = Math.max(rim, Math.hypot(mesh.positions[i + first]! - middle[first]!, mesh.positions[i + second]! - middle[second]!));
    }
    return Math.max(narrowest, rim + 0.02);
  }) as [number, number];

  const radius = new Float32Array(cu * (cv + 1));
  const floor = new Float32Array(cu * (cv + 1));
  const positions = new Float32Array(cu * (cv + 1) * 3);
  const ray = new Ray();
  const place = (j: number) => {
    // Rows crowd toward the ends, where the radius changes fastest.
    const u = j / cv;
    const t = 0.4 * u + 0.3 * (1 - Math.cos(Math.PI * u));
    return [start - HEM_GAP + (end - start + 2 * HEM_GAP) * t, t] as const;
  };
  const aim = (s: number, t: number, i: number) => {
    const angle = (i / cu) * 2 * Math.PI;
    ray.origin.set(centre(s, t, 0), centre(s, t, 1), centre(s, t, 2));
    ray.direction.set(0, 0, 0).setComponent(first, Math.cos(angle)).setComponent(second, Math.sin(angle));
  };
  for (let j = 0; j <= cv; j++) {
    const [s, t] = place(j);
    for (let i = 0; i < cu; i++) {
      const at = j * cu + i;
      if (j === 0 || j === cv) {
        floor[at] = radius[at] = hems[j === 0 ? 0 : 1];
        continue;
      }
      aim(s, t, i);
      let outermost = 0;
      for (const hit of tree.raycast(ray, DoubleSide)) outermost = Math.max(outermost, hit.distance);
      // No narrower than the hems, so that the threads stay of similar length around a thin part and a wide one.
      floor[at] = Math.max(narrowest, outermost + FABRIC_OFFSET);
      radius[at] = Math.max(floor[at]!, widest);
    }
  }

  stretchMembrane(radius, floor, cu, Array.from({ length: cv + 1 }, (_, j) => place(j)[0]));
  for (let j = 0; j <= cv; j++) {
    const [s, t] = place(j);
    for (let i = 0; i < cu; i++) {
      aim(s, t, i);
      ray.at(radius[j * cu + i]!, hitPoint).toArray(positions, (j * cu + i) * 3);
    }
  }
  spaceEvenly(positions, cu, cv);
  return positions;
}

const hitPoint = new Vector3();

/**
 * Projected over-relaxation of a membrane in radius over (angle, position along the axis), solved from a coarse grid to
 * the full one. Its curvature along the axis balances its curvature around it, so it crosses a gap as a flat chord and
 * pulls in toward a waist, but no radius goes below its floor. The first and last rows stay.
 */
function stretchMembrane(radius: Float32Array, floor: Float32Array, cu: number, heights: readonly number[]): void {
  const cv = heights.length - 1;
  for (const stride of [4, 2, 1]) {
    const angle = (2 * Math.PI * stride) / cu;
    for (let sweep = 0; sweep < SWEEPS; sweep++) {
      for (let j = stride; j < cv; j += stride) {
        const below = heights[j]! - heights[j - stride]!;
        const above = heights[j + stride]! - heights[j]!;
        const down = 2 / (below * (below + above));
        const up = 2 / (above * (below + above));
        for (let i = 0; i < cu; i += stride) {
          const at = j * cu + i;
          const r = radius[at]!;
          const left = radius[j * cu + ((i + cu - stride) % cu)]!;
          const right = radius[j * cu + ((i + stride) % cu)]!;
          const around = 1 / (r * angle) ** 2;
          // The curvature of a curve in polar coordinates, which is zero along a straight chord.
          const slope = Math.min(4, ((right - left) / (2 * angle * r)) ** 2);
          const balance = (down * radius[at - stride * cu]! + up * radius[at + stride * cu]! + around * (left + right) - (1 + 2 * slope) / r)
            / (down + up + 2 * around);
          radius[at] = Math.max(floor[at]!, r + 1.6 * (balance - r));
        }
      }
    }
    if (stride > 1) refine(radius, floor, cu, cv, stride / 2);
  }
}

/** Fills the points of the lattice with half the spacing from those of the coarser one. */
function refine(radius: Float32Array, floor: Float32Array, cu: number, cv: number, step: number): void {
  for (let j = step; j < cv; j += step) {
    const rows = j % (2 * step) === 0 ? [j] : [j - step, j + step];
    for (let i = 0; i < cu; i += step) {
      if (rows.length === 1 && i % (2 * step) === 0) continue;
      const columns = i % (2 * step) === 0 ? [i] : [i - step, (i + step) % cu];
      let sum = 0;
      for (const row of rows) for (const column of columns) sum += radius[row * cu + column]!;
      radius[j * cu + i] = Math.max(floor[j * cu + i]!, sum / (rows.length * columns.length));
    }
  }
}

/**
 * Puts the vertices of every ring and then of every column at equal distances along it, so that no thread is long just
 * because the sleeve climbs steeply from a waist to the tip of a part.
 */
function spaceEvenly(p: Float32Array, columns: number, rows: number): void {
  for (let j = 1; j < rows; j++) space(p, j * columns, 1, columns, true);
  for (let i = 0; i < columns; i++) space(p, i, columns, rows + 1, false);
}

/** Spaces the `count` vertices start, start + stride, … evenly on the line through them. A ring also closes. */
function space(p: Float32Array, start: number, stride: number, count: number, closed: boolean): void {
  const segments = closed ? count : count - 1;
  const line = new Float32Array((segments + 1) * 3);
  const along = new Float32Array(segments + 1);
  for (let k = 0; k <= segments; k++) {
    const at = (start + (k % count) * stride) * 3;
    line.set(p.subarray(at, at + 3), k * 3);
    if (k > 0) along[k] = along[k - 1]! + Math.hypot(line[k * 3]! - line[k * 3 - 3]!, line[k * 3 + 1]! - line[k * 3 - 2]!, line[k * 3 + 2]! - line[k * 3 - 1]!);
  }
  let segment = 0;
  for (let k = 1; k < segments; k++) {
    const target = (k / segments) * along[segments]!;
    while (segment < segments - 1 && along[segment + 1]! < target) segment++;
    const f = (target - along[segment]!) / (along[segment + 1]! - along[segment]! || 1);
    for (let c = 0; c < 3; c++) {
      p[(start + k * stride) * 3 + c] = line[segment * 3 + c]! + (line[segment * 3 + 3 + c]! - line[segment * 3 + c]!) * f;
    }
  }
}
