// Wraps the fabric around an object as a structured grid: cells[0] around by cells[1] along. A tube is swept along the
// centre line of the knot. A sleeve is stretched over everything else.

import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { ObjectMeshData } from '../contracts/geometry';
import type { DistanceField } from './distanceField';
import { clearSurface, FABRIC_OFFSET } from './fabric/clearance';
import { stretchSleeve } from './fabric/sleeve';
import { loopFrames, resampleLoop } from './mesh/curve';
import type { TriangleMesh } from './mesh/mesh';
import { outerSurface } from './mesh/outer';
import { add, read, scale } from './mesh/vec3';

export { FABRIC_OFFSET };

/** Rest lengths are the wrapped lengths divided by this, so the fabric is under tension. */
export const PRETENSION = 1.15;
/** Vertex steps (around, along) of the six constraints that every vertex owns. */
export const CONSTRAINT_OFFSETS: readonly (readonly [number, number])[] = [
  [1, 0], [0, 1], [1, 1], [1, -1], [2, 0], [0, 2],
];

/** Vertex (i, j) has index j * cells[0] + i. u runs around and v along, and cross(du, dv) points outward. */
export interface FabricGrid {
  readonly cells: readonly [number, number];
  /** True for a tube, whose last ring joins the first. A sleeve has one more row, and its first and last are hems. */
  readonly closedV: boolean;
  /** Vertex rows: cells[1] for a tube, cells[1] + 1 for a sleeve. */
  readonly rows: number;
  /** xyz of each vertex on the object. These are also the places the vertices are held to. */
  readonly positions: Float32Array<ArrayBuffer>;
  /** Six rest lengths for each vertex, in the order of CONSTRAINT_OFFSETS; 0 where the constraint does not exist. */
  readonly rest: Float32Array<ArrayBuffer>;
  /** Mean rest length of one full trip [around, along], for the weave repeats. */
  readonly uvWorldSize: readonly [number, number];
}

/** `surface` is outerSurface(mesh), for a caller that has it. */
export function buildFabricGrid(
  mesh: ObjectMeshData, field: DistanceField, cells: readonly [number, number], surface?: TriangleMesh,
): FabricGrid {
  const [cu, cv] = cells;
  if (cu % 4 !== 0 || cv % 4 !== 0) throw new Error('fabric axes must be multiples of four');
  const { topology } = mesh;
  if (topology.kind === 'tube') return withRestLengths(sweep(topology.centreLine, topology.radius + FABRIC_OFFSET, cu, cv), cells, true);
  // One search tree over the outer surface serves both steps.
  surface ??= outerSurface(mesh);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(surface.positions, 3));
  // The tree reorders the index, so it gets its own copy.
  geometry.setIndex(new BufferAttribute(surface.indices.slice(), 1));
  const tree = new MeshBVH(geometry);
  const positions = stretchSleeve(mesh, tree, topology.axis, cu, cv);
  clearSurface(mesh, field, tree, gridTriangles({ cells, rows: cv + 1 }), positions, cu, cv);
  return withRestLengths(positions, cells, false);
}

/** Two triangles for each cell, facing outward. */
export function gridTriangles({ cells: [cu, cv], rows }: Pick<FabricGrid, 'cells' | 'rows'>): Uint32Array<ArrayBuffer> {
  const indices = new Uint32Array(cu * cv * 6);
  for (let j = 0; j < cv; j++) {
    for (let i = 0; i < cu; i++) {
      const at = (x: number, y: number) => (y % rows) * cu + (x % cu);
      indices.set([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1)], (j * cu + i) * 6);
    }
  }
  return indices;
}

function sweep(centreLine: Float32Array, radius: number, cu: number, cv: number): Float32Array<ArrayBuffer> {
  const line = Array.from({ length: centreLine.length / 3 }, (_, i) => read(centreLine, i));
  const points = resampleLoop(line, cv);
  const frames = loopFrames(points);
  const positions = new Float32Array(cu * cv * 3);
  frames.forEach(({ normal, binormal }, j) => {
    for (let i = 0; i < cu; i++) {
      const angle = (i / cu) * 2 * Math.PI;
      positions.set(add(points[j]!, add(scale(normal, radius * Math.cos(angle)), scale(binormal, radius * Math.sin(angle)))), (j * cu + i) * 3);
    }
  });
  return positions;
}

function withRestLengths(positions: Float32Array<ArrayBuffer>, cells: readonly [number, number], closedV: boolean): FabricGrid {
  const [cu, cv] = cells;
  const rows = closedV ? cv : cv + 1;
  const rest = new Float32Array(cu * rows * 6);
  let around = 0;
  let along = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cu; i++) {
      const v = j * cu + i;
      CONSTRAINT_OFFSETS.forEach(([di, dj], k) => {
        let row = j + dj;
        if (closedV) row = (row + cv) % cv;
        else if (row < 0 || row > cv) return;
        const other = row * cu + ((i + di) % cu);
        rest[v * 6 + k] = Math.hypot(
          positions[other * 3]! - positions[v * 3]!,
          positions[other * 3 + 1]! - positions[v * 3 + 1]!,
          positions[other * 3 + 2]! - positions[v * 3 + 2]!,
        ) / PRETENSION;
      });
      around += rest[v * 6]!;
      along += rest[v * 6 + 1]!;
    }
  }
  return { cells, closedV, rows, positions, rest, uvWorldSize: [around / rows, along / cu] };
}
