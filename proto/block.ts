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
