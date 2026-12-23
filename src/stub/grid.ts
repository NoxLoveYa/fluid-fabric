// The rest shape of the stub fabric. Arrays hold render vertices, so the seam vertices are duplicated.

import { CatmullRomCurve3, Vector3 } from 'three/webgpu';
import type { ObjectMeshData } from '../contracts/geometry';
import { TIER_SPECS } from '../contracts/quality';

export const FABRIC_OFFSET = 0.012;
/** The sleeve leaves this angle open around each pole of its ellipsoid. */
const POLE_ANGLE = 0.3;

export interface Grid {
  readonly cells: readonly [number, number];
  readonly closedV: boolean;
  readonly vertexCount: number;
  /** xyz per vertex. */
  readonly rest: Float32Array;
  readonly uvWorldSize: readonly [number, number];
  /** Vertex at a column and row, wrapped around closed axes and clamped at open ends. */
  at(i: number, j: number): number;
  /** Moves a point that is less than clearance above the object to that height. */
  keepOutside(point: Vector3, clearance: number): void;
}

interface Surface {
  point(i: number, j: number): Vector3;
  keepOutside(point: Vector3, clearance: number): void;
}

export function buildGrid(object: ObjectMeshData): Grid {
  const { topology } = object;
  const closedV = topology.kind === 'tube';
  const cells = closedV ? TIER_SPECS.lite.tubeGrid : TIER_SPECS.lite.sleeveGrid;
  const [cu, cv] = cells;
  const { point, keepOutside } = topology.kind === 'tube'
    ? tube(topology.centreLine, topology.radius, cu, cv)
    : sleeve(object.positions, 'xyz'.indexOf(topology.axis), cu, cv);

  const vertexCount = (cu + 1) * (cv + 1);
  const rest = new Float32Array(vertexCount * 3);
  for (let j = 0; j <= cv; j++) {
    // The modulo makes the seam vertices equal to the bit.
    for (let i = 0; i <= cu; i++) point(i % cu, closedV ? j % cv : j).toArray(rest, (j * (cu + 1) + i) * 3);
  }

  const at = (i: number, j: number) => {
    const row = closedV ? (j + cv) % cv : Math.min(cv, Math.max(0, j));
    return row * (cu + 1) + ((i + cu) % cu);
  };
  let around = 0;
  let along = 0;
  for (let j = 0; j < cv; j++) {
    for (let i = 0; i < cu; i++) {
      around += distance(rest, at(i, j), at(i + 1, j));
      along += distance(rest, at(i, j), at(i, j + 1));
    }
  }
  return { cells, closedV, vertexCount, rest, uvWorldSize: [around / cv, along / cu], at, keepOutside };
}

function tube(centreLine: Float32Array, radius: number, cu: number, cv: number): Surface {
  const points: Vector3[] = [];
  for (let i = 0; i < centreLine.length; i += 3) points.push(new Vector3().fromArray(centreLine, i));
  const curve = new CatmullRomCurve3(points, true);
  curve.arcLengthDivisions = points.length * 2;
  const { normals, binormals } = curve.computeFrenetFrames(cv, true);
  const centres = Array.from({ length: cv }, (_, j) => curve.getPointAt(j / cv));
  return {
    point(i, j) {
      const angle = (i / cu) * 2 * Math.PI;
      return centres[j]!.clone()
        .addScaledVector(normals[j]!, (radius + FABRIC_OFFSET) * Math.cos(angle))
        .addScaledVector(binormals[j]!, (radius + FABRIC_OFFSET) * Math.sin(angle));
    },
    keepOutside(point, clearance) {
      let nearest = centres[0]!;
      for (const centre of centres) if (centre.distanceToSquared(point) < nearest.distanceToSquared(point)) nearest = centre;
      const away = point.distanceTo(nearest);
      if (away < radius + clearance) point.sub(nearest).multiplyScalar((radius + clearance) / Math.max(1e-6, away)).add(nearest);
    },
  };
}

/** An ellipsoid with the proportions of the bounding box, large enough to hold every vertex. */
function sleeve(positions: Float32Array, axis: number, cu: number, cv: number): Surface {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  positions.forEach((value, i) => {
    low[i % 3] = Math.min(low[i % 3]!, value);
    high[i % 3] = Math.max(high[i % 3]!, value);
  });
  const centre = low.map((value, k) => (value + high[k]!) / 2);
  const half = low.map((value, k) => Math.max(0.01, (high[k]! - value) / 2));
  let reach = 0;
  for (let i = 0; i < positions.length; i += 3) {
    reach = Math.max(reach, Math.hypot(...half.map((h, k) => (positions[i + k]! - centre[k]!) / h)));
  }
  const size = half.map((h) => h * reach + FABRIC_OFFSET);
  const [first, second] = [(axis + 1) % 3, (axis + 2) % 3];
  const middle = new Vector3().fromArray(centre);
  return {
    point(i, j) {
      const angle = (i / cu) * 2 * Math.PI;
      const latitude = POLE_ANGLE + (j / cv) * (Math.PI - 2 * POLE_ANGLE);
      const out = [0, 0, 0];
      out[first] = centre[first]! + size[first]! * Math.sin(latitude) * Math.cos(angle);
      out[second] = centre[second]! + size[second]! * Math.sin(latitude) * Math.sin(angle);
      out[axis] = centre[axis]! - size[axis]! * Math.cos(latitude);
      return new Vector3().fromArray(out);
    },
    keepOutside(point, clearance) {
      const inner = new Vector3().fromArray(size).addScalar(clearance - FABRIC_OFFSET);
      const share = point.clone().sub(middle).divide(inner).length();
      if (share < 1) point.sub(middle).divideScalar(Math.max(1e-6, share)).add(middle);
    },
  };
}

export function distance(p: Float32Array, a: number, b: number): number {
  return Math.hypot(p[a * 3]! - p[b * 3]!, p[a * 3 + 1]! - p[b * 3 + 1]!, p[a * 3 + 2]! - p[b * 3 + 2]!);
}

/** Two triangles per cell in cell order, wound so that front faces point away from the object. */
export function gridIndices([cu, cv]: readonly [number, number]): Uint32Array {
  const indices = new Uint32Array(cu * cv * 6);
  for (let j = 0; j < cv; j++) {
    for (let i = 0; i < cu; i++) {
      const a = j * (cu + 1) + i;
      const d = a + cu + 1;
      indices.set([a, a + 1, d + 1, a, d + 1, d], (j * cu + i) * 6);
    }
  }
  return indices;
}
