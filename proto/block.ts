// A block of fluid particles at rest spacing, used to fill the scenes of the gates.

import { knotCentreLine, TUBE_RADIUS, type Vec3 } from './geometry/knot';

export interface Block {
  /** Lower corner of the block. */
  readonly min: Vec3;
  /** Particles along x and z; layers are added upwards until `count` is reached. */
  readonly columns: readonly [number, number];
  readonly count: number;
  /** Leaves out places that are inside the knot or its fabric. */
  readonly aroundKnot?: boolean;
}

/** A ball of particles at rest spacing. */
export interface Ball {
  readonly centre: Vec3;
  readonly radius: number;
}

export function ballPoints({ centre, radius }: Ball, spacing: number): Vec3[] {
  const points: Vec3[] = [];
  const n = Math.ceil(radius / spacing);
  for (let y = -n; y <= n; y++) {
    for (let z = -n; z <= n; z++) {
      for (let x = -n; x <= n; x++) {
        const d: Vec3 = [x * spacing, y * spacing, z * spacing];
        if (Math.hypot(...d) <= radius) points.push([centre[0] + d[0], centre[1] + d[1], centre[2] + d[2]]);
      }
    }
  }
  return points;
}

/** A flat round pool: layers one spacing apart, from the top one downwards. */
export interface Disc {
  readonly top: Vec3;
  readonly radius: number;
  readonly layers: number;
}

export function discPoints({ top, radius, layers }: Disc, spacing: number): Vec3[] {
  const points: Vec3[] = [];
  const n = Math.ceil(radius / spacing);
  for (let y = 0; y < layers; y++) {
    for (let z = -n; z <= n; z++) {
      for (let x = -n; x <= n; x++) {
        if (Math.hypot(x, z) * spacing <= radius) points.push([top[0] + x * spacing, top[1] - y * spacing, top[2] + z * spacing]);
      }
    }
  }
  return points;
}

export type Shape = Block | Ball | Disc;

export function shapePoints(shape: Shape, spacing: number): Vec3[] {
  if ('layers' in shape) return discPoints(shape, spacing);
  return 'radius' in shape ? ballPoints(shape, spacing) : blockPoints(shape, spacing);
}

export function blockPoints(block: Block, spacing: number): Vec3[] {
  const centre = block.aroundKnot ? knotCentreLine(512).points : [];
  const reach = TUBE_RADIUS + 0.03;
  const points: Vec3[] = [];
  const [columnsX, columnsZ] = block.columns;
  for (let y = 0; points.length < block.count; y++) {
    if (y > 2000) throw new Error('the block does not fit');
    for (let z = 0; z < columnsZ && points.length < block.count; z++) {
      for (let x = 0; x < columnsX && points.length < block.count; x++) {
        const p: Vec3 = [block.min[0] + x * spacing, block.min[1] + y * spacing, block.min[2] + z * spacing];
        // A tiny offset for each layer keeps the lattice from standing in perfect columns.
        p[0] += (y % 2) * 0.1 * spacing;
        p[2] += (y % 3) * 0.1 * spacing;
        const blocked = centre.some((c) => Math.abs(c[1] - p[1]) < reach && Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]) < reach);
        if (!blocked) points.push(p);
      }
    }
  }
  return points;
}
