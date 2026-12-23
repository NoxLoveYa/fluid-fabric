// The fabric as a structured grid: a closed tube around the knot, or a flat patch for G4.
// Triangle winding and vertex order make cross(du, dv) point to the outer side.

import { add, distance, knotCentreLine, loopFrames, scale, TUBE_RADIUS, type Vec3 } from './knot';

export const FABRIC_OFFSET = 0.012;
/** Rest lengths are the wrapped lengths divided by this, so the fabric is under tension. */
export const PRETENSION = 1.15;
/** Vertex steps (around, along) of the six constraints that every vertex owns. */
export const CONSTRAINT_OFFSETS: readonly (readonly [number, number])[] = [
  [1, 0], [0, 1], [1, 1], [1, -1], [2, 0], [0, 2],
];

export interface FabricGrid {
  readonly nu: number;
  readonly nv: number;
  readonly wrap: boolean;
  /** vec4: position and inverse mass. */
  readonly positions: Float32Array<ArrayBuffer>;
  /** vec4: place on the object, and 1 for an anchored vertex. */
  readonly anchors: Float32Array<ArrayBuffer>;
  /** Six rest lengths for each vertex; 0 where the constraint does not exist. */
  readonly rest: Float32Array<ArrayBuffer>;
  /** Wrapped size [around, along] in world units, for the weave repeats. */
  readonly uvWorldSize: [number, number];
}

export function tubeGrid(nu: number, nv: number): FabricGrid {
  const { points, length } = knotCentreLine(nv);
  const frames = loopFrames(points);
  const radius = TUBE_RADIUS + FABRIC_OFFSET;
  const vertices: Vec3[] = [];
  for (let j = 0; j < nv; j++) {
    const { normal, binormal } = frames[j]!;
    for (let i = 0; i < nu; i++) {
      const angle = (i / nu) * 2 * Math.PI;
      vertices.push(add(points[j]!, add(scale(normal, radius * Math.cos(angle)), scale(binormal, radius * Math.sin(angle)))));
    }
  }
  return build(nu, nv, true, vertices, () => false, [2 * Math.PI * radius, length]);
}

/** A horizontal square at y = 0 with a pinned border. Its outer side is up. */
export function patchGrid(n: number, size: number): FabricGrid {
  const vertices: Vec3[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) vertices.push([(j / (n - 1) - 0.5) * size, 0, (i / (n - 1) - 0.5) * size]);
  }
  return build(n, n, false, vertices, (i, j) => i === 0 || j === 0 || i === n - 1 || j === n - 1, [size, size]);
}

function build(
  nu: number, nv: number, wrap: boolean, vertices: Vec3[],
  pinned: (i: number, j: number) => boolean, uvWorldSize: [number, number],
): FabricGrid {
  if (nu % 4 !== 0 || nv % 4 !== 0) throw new Error('fabric axes must be multiples of four');
  const count = nu * nv;
  const positions = new Float32Array(count * 4);
  const anchors = new Float32Array(count * 4);
  const rest = new Float32Array(count * 6);
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const v = j * nu + i;
      positions.set([...vertices[v]!, pinned(i, j) ? 0 : 1], v * 4);
      anchors.set([...vertices[v]!, (i + j) % 2 === 0 ? 1 : 0], v * 4);
      CONSTRAINT_OFFSETS.forEach(([di, dj], k) => {
        let a = i + di;
        let b = j + dj;
        if (wrap) {
          a = (a + nu) % nu;
          b = (b + nv) % nv;
        } else if (a < 0 || a >= nu || b < 0 || b >= nv) return;
        rest[v * 6 + k] = distance(vertices[v]!, vertices[b * nu + a]!) / PRETENSION;
      });
    }
  }
  return { nu, nv, wrap, positions, anchors, rest, uvWorldSize };
}

export function cellCounts(grid: FabricGrid): [number, number] {
  return grid.wrap ? [grid.nu, grid.nv] : [grid.nu - 1, grid.nv - 1];
}

/** Two triangles for each cell, wound so that the normal points to the outer side. */
export function gridTriangles(grid: FabricGrid): Uint32Array<ArrayBuffer> {
  const [cu, cv] = cellCounts(grid);
  const indices = new Uint32Array(cu * cv * 6);
  for (let j = 0; j < cv; j++) {
    for (let i = 0; i < cu; i++) {
      const at = (x: number, y: number) => (y % grid.nv) * grid.nu + (x % grid.nu);
      indices.set([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1)], (j * cu + i) * 6);
    }
  }
  return indices;
}
