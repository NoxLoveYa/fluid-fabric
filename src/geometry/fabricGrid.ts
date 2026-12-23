// Wraps the fabric around an object as a structured grid: cells[0] around by cells[1] along. A tube is swept along the
// centre line of the knot. A sleeve starts as a barrel outside the object and is relaxed onto it under tension.

import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { ObjectMeshData } from '../contracts/geometry';
import { sampleField, voxelSize, type DistanceField } from './distanceField';
import { loopFrames, resampleLoop } from './mesh/curve';
import { bounds, inspect } from './mesh/mesh';
import { outerSurface } from './mesh/outer';
import { add, read, scale, type Vec3 } from './mesh/vec3';

export const FABRIC_OFFSET = 0.012;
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

export function buildFabricGrid(mesh: ObjectMeshData, field: DistanceField, cells: readonly [number, number]): FabricGrid {
  const [cu, cv] = cells;
  if (cu % 4 !== 0 || cv % 4 !== 0) throw new Error('fabric axes must be multiples of four');
  const { topology } = mesh;
  if (topology.kind === 'tube') return withRestLengths(sweep(topology.centreLine, topology.radius + FABRIC_OFFSET, cu, cv), cells, true);
  const positions = relaxSleeve(mesh, field, topology.axis, cu, cv);
  clearSurface(mesh, field, positions, cu, cv);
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

/** Relaxation from coarse to fine: [most cells on an axis, iterations]. */
const LEVELS: readonly (readonly [number, number])[] = [[48, 400], [96, 150], [Infinity, 30]];
/** How far beyond each end of the object the hems sit. */
const HEM_GAP = 0.015;

function relaxSleeve(mesh: ObjectMeshData, field: DistanceField, axisName: 'x' | 'y' | 'z', cu: number, cv: number): Float32Array<ArrayBuffer> {
  const axis = 'xyz'.indexOf(axisName);
  const first = (axis + 1) % 3;
  const second = (axis + 2) % 3;
  const { low, high } = bounds(mesh.positions);
  const [start, end] = [low[axis]!, high[axis]!];
  // The middle of the object at each end, so that the hems sit where the object stops and not on the origin's axis.
  const endCentre = (at: number): Vec3 => {
    const near = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      if (Math.abs(mesh.positions[i + axis]! - at) < 0.08) near.push(mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!);
    }
    const box = bounds(near);
    return scale(add(box.low, box.high), 0.5);
  };
  const centres = [endCentre(start), endCentre(end)] as const;
  const centre = (s: number, k: number) => centres[0][k]! + (centres[1][k]! - centres[0][k]!) * ((s - start) / (end - start));
  let widest = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const s = mesh.positions[i + axis]!;
    widest = Math.max(widest, Math.hypot(mesh.positions[i + first]! - centre(s, first), mesh.positions[i + second]! - centre(s, second)));
  }
  const narrowest = Math.min(0.19, Math.max(0.08, 0.3 * widest));
  // A hem goes around the whole of a flat end, such as the foot or the mouth of a vessel.
  const hems = centres.map((middle, e) => {
    let rim = 0;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      if (Math.abs(mesh.positions[i + axis]! - (e === 0 ? start : end)) > 0.02) continue;
      rim = Math.max(rim, Math.hypot(mesh.positions[i + first]! - middle[first]!, mesh.positions[i + second]! - middle[second]!));
    }
    return Math.max(narrowest, rim + 0.02);
  }) as [number, number];
  const barrel = Math.max(widest + 0.05, ...hems);

  // The barrel as a profile of (axial position, radius): in from the hem, along the side and back to the other hem.
  const profile = [[start - HEM_GAP, hems[0]], [start - HEM_GAP, barrel], [end + HEM_GAP, barrel], [end + HEM_GAP, hems[1]]] as const;
  const lengths = [barrel - hems[0], end - start + 2 * HEM_GAP, barrel - hems[1]];
  const total = lengths[0]! + lengths[1]! + lengths[2]!;
  let columns = 0;
  let rows = 0;
  let positions = new Float32Array(0);
  for (const [limit, iterations] of LEVELS) {
    const nextColumns = Math.min(cu, limit);
    const nextRows = Math.min(cv, limit);
    if (nextColumns === columns && nextRows === rows) continue;
    if (positions.length === 0) {
      positions = new Float32Array(nextColumns * (nextRows + 1) * 3);
      for (let j = 0; j <= nextRows; j++) {
        let along = (j / nextRows) * total;
        let segment = 0;
        while (segment < 2 && along > lengths[segment]!) along -= lengths[segment++]!;
        const f = along / lengths[segment]!;
        const s = profile[segment]![0] + (profile[segment + 1]![0] - profile[segment]![0]) * f;
        const r = profile[segment]![1] + (profile[segment + 1]![1] - profile[segment]![1]) * f;
        for (let i = 0; i < nextColumns; i++) {
          const angle = (i / nextColumns) * 2 * Math.PI;
          const at = (j * nextColumns + i) * 3;
          positions[at + axis] = s;
          positions[at + first] = centre(s, first) + r * Math.cos(angle);
          positions[at + second] = centre(s, second) + r * Math.sin(angle);
        }
      }
    } else positions = refine(positions, columns, rows, nextColumns, nextRows);
    columns = nextColumns;
    rows = nextRows;
    relax(field, positions, columns, rows, iterations);
  }
  return positions;
}

/** Bilinear resampling of a sleeve grid to more cells. */
function refine(from: Float32Array, columns: number, rows: number, toColumns: number, toRows: number): Float32Array<ArrayBuffer> {
  const to = new Float32Array(toColumns * (toRows + 1) * 3);
  for (let j = 0; j <= toRows; j++) {
    const y = (j / toRows) * rows;
    const y0 = Math.min(rows - 1, Math.floor(y));
    const fy = y - y0;
    for (let i = 0; i < toColumns; i++) {
      const x = (i / toColumns) * columns;
      const x0 = Math.floor(x);
      const x1 = (x0 + 1) % columns;
      const fx = x - x0;
      for (let k = 0; k < 3; k++) {
        const at = (column: number, row: number) => from[(row * columns + column) * 3 + k]!;
        to[(j * toColumns + i) * 3 + k] = (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy)
          + (at(x0, y0 + 1) * (1 - fx) + at(x1, y0 + 1) * fx) * fy;
      }
    }
  }
  return to;
}

/** Each vertex moves toward the mean of its neighbours and is then pushed back out of the object. The hems stay. */
function relax(field: DistanceField, p: Float32Array, columns: number, rows: number, iterations: number): void {
  const row = columns * 3;
  for (let iteration = 0; iteration < iterations; iteration++) {
    const spread = iteration % 8 === 7;
    if (spread) spaceRows(p, columns, rows);
    for (let j = 1; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const at = j * row + i * 3;
        const left = j * row + ((i + columns - 1) % columns) * 3;
        const right = j * row + ((i + 1) % columns) * 3;
        let dx = (p[left]! + p[right]! + p[at - row]! + p[at + row]!) / 4 - p[at]!;
        let dy = (p[left + 1]! + p[right + 1]! + p[at - row + 1]! + p[at + row + 1]!) / 4 - p[at + 1]!;
        let dz = (p[left + 2]! + p[right + 2]! + p[at - row + 2]! + p[at + row + 2]!) / 4 - p[at + 2]!;
        // A short step, so that no vertex jumps through a thin part.
        const step = Math.hypot(dx, dy, dz);
        if (step > 0.03) {
          dx *= 0.03 / step;
          dy *= 0.03 / step;
          dz *= 0.03 / step;
        }
        const x = p[at]! + dx;
        const y = p[at + 1]! + dy;
        const z = p[at + 2]! + dz;
        const depth = FABRIC_OFFSET - sampleField(field, x, y, z);
        if (depth <= 0) {
          p[at] = x;
          p[at + 1] = y;
          p[at + 2] = z;
          continue;
        }
        const gx = sampleField(field, x, y, z, 0);
        const gy = sampleField(field, x, y, z, 1);
        const gz = sampleField(field, x, y, z, 2);
        const push = depth / (Math.hypot(gx, gy, gz) || 1);
        p[at] = x + gx * push;
        p[at + 1] = y + gy * push;
        p[at + 2] = z + gz * push;
      }
    }
  }
}

/** Puts the vertices of every column at equal distances along it. */
function spaceRows(p: Float32Array, columns: number, rows: number): void {
  const line = new Float32Array((rows + 1) * 3);
  const along = new Float32Array(rows + 1);
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j <= rows; j++) {
      const at = (j * columns + i) * 3;
      line.set(p.subarray(at, at + 3), j * 3);
      if (j > 0) along[j] = along[j - 1]! + Math.hypot(line[j * 3]! - line[j * 3 - 3]!, line[j * 3 + 1]! - line[j * 3 - 2]!, line[j * 3 + 2]! - line[j * 3 - 1]!);
    }
    let segment = 0;
    for (let j = 1; j < rows; j++) {
      const target = (j / rows) * along[rows]!;
      while (segment < rows - 1 && along[segment + 1]! < target) segment++;
      const f = (target - along[segment]!) / (along[segment + 1]! - along[segment]! || 1);
      for (let k = 0; k < 3; k++) {
        p[(j * columns + i) * 3 + k] = line[segment * 3 + k]! + (line[segment * 3 + 3 + k]! - line[segment * 3 + k]!) * f;
      }
    }
  }
}

/** The least distance between the object and the middle of a triangle or of one of its edges. */
const MIDDLE_CLEARANCE = 0.006;

/**
 * The field is only good to a fraction of a voxel, and a flat triangle cuts into a round surface even when its
 * corners are clear. So the vertices, edge middles and centres near the surface are measured against the triangles
 * of the object, and pushed out where they are too close.
 */
function clearSurface(mesh: ObjectMeshData, field: DistanceField, p: Float32Array, cu: number, cv: number): void {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  // The tree reorders the index, so it gets its own copy.
  geometry.setIndex(new BufferAttribute(outerSurface(mesh).indices.slice(), 1));
  const tree = new MeshBVH(geometry);
  const index = geometry.index!.array;
  const { closed } = inspect(mesh);
  const voxel = voxelSize(field.resolution);
  const point = new Vector3();
  const corners = [new Vector3(), new Vector3(), new Vector3()] as const;
  const normal = new Vector3();
  const away = new Vector3();
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };

  /** How much the point must move along `away` to be `clearance` outside the object. */
  const shortfall = (clearance: number): number => {
    const estimate = sampleField(field, point.x, point.y, point.z);
    if (estimate > clearance + voxel) return 0;
    tree.closestPointToPoint(point, hit);
    const face = hit.faceIndex * 3;
    corners.forEach((corner, k) => corner.fromArray(mesh.positions, index[face + k]! * 3));
    normal.subVectors(corners[1], corners[0]).cross(away.subVectors(corners[2], corners[0])).normalize();
    away.subVectors(point, hit.point);
    // Close to the surface the face tells the side; the parts of a model may overlap, so farther in the field does.
    const inside = closed && (estimate < -voxel || (estimate <= voxel && away.dot(normal) < 0));
    if (!inside && hit.distance >= clearance) return 0;
    if (hit.distance < 1e-6) away.copy(normal);
    else away.multiplyScalar((inside ? -1 : 1) / hit.distance);
    return clearance - (inside ? -hit.distance : hit.distance);
  };

  const move = (vertex: number, amount: number) => {
    // The hems are the two outer rows, which stay where they are.
    if (vertex < cu || vertex >= cu * cv) return;
    p[vertex * 3] = p[vertex * 3]! + away.x * amount;
    p[vertex * 3 + 1] = p[vertex * 3 + 1]! + away.y * amount;
    p[vertex * 3 + 2] = p[vertex * 3 + 2]! + away.z * amount;
  };

  const triangles = gridTriangles({ cells: [cu, cv], rows: cv + 1 });
  // The corners that each sample lies between: three edge middles and the centre.
  const samples = [[0, 1], [1, 2], [2, 0], [0, 1, 2]] as const;
  for (let pass = 0; pass < 8; pass++) {
    let moved = 0;
    for (let v = cu; v < cu * cv; v++) {
      point.fromArray(p, v * 3);
      const amount = shortfall(FABRIC_OFFSET * 0.75);
      if (amount <= 0) continue;
      move(v, amount + FABRIC_OFFSET * 0.25);
      moved++;
    }
    for (let t = 0; t < triangles.length; t += 3) {
      for (const sample of samples) {
        point.set(0, 0, 0);
        for (const corner of sample) point.add(corners[0].fromArray(p, triangles[t + corner]! * 3));
        point.divideScalar(sample.length);
        const amount = shortfall(MIDDLE_CLEARANCE);
        if (amount <= 0) continue;
        for (const corner of sample) move(triangles[t + corner]!, amount + 0.001);
        moved++;
      }
    }
    if (moved === 0) break;
  }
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
