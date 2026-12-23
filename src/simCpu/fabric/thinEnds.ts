// Which vertices of the wrapped fabric lie over a thin end of the object, such as the tip of a part, a foot or a rim.
// A net under tension slides off such an end, so the solver holds these by friction, and it lifts them and their
// neighbours, because the flat cells of the lite grid would cut through the round of the end (collide of solver.ts).

import { sampleField, type DistanceField } from '../../geometry/distanceField';
import type { FabricGrid } from '../../geometry/fabricGrid';

/** How far from a vertex the object has to have ended on every side, and how deep under it. */
const AROUND = 0.14;
const UNDER = 0.02;
/** A vertex farther than this from the object spans a gap, and rests on nothing. */
const TOUCHING = 0.025;
/** Eight directions along the surface. */
const WAYS = Array.from({ length: 8 }, (_, k) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)] as const);

/** 2 for each vertex that lies over a thin end, 1 for each neighbour of one, else 0. */
export function thinEnds(grid: FabricGrid, field: DistanceField): Uint8Array {
  const { positions } = grid;
  const ends = new Uint8Array(positions.length / 3);
  // A closed tube has none: its strands run on wherever they go.
  if (grid.closedV) return ends;
  for (let v = 0; v < ends.length; v++) {
    const x = positions[v * 3]!, y = positions[v * 3 + 1]!, z = positions[v * 3 + 2]!;
    const distance = sampleField(field, x, y, z);
    if (distance > TOUCHING) continue;
    let nx = sampleField(field, x, y, z, 0), ny = sampleField(field, x, y, z, 1), nz = sampleField(field, x, y, z, 2);
    const length = Math.max(Math.hypot(nx, ny, nz), 1e-6);
    nx /= length;
    ny /= length;
    nz /= length;
    // Two directions across the normal, from whichever axis is not along it.
    const [ax, ay] = Math.abs(nx) < 0.9 ? [1, 0] : [0, 1];
    let sx = -nz * ay, sy = nz * ax, sz = nx * ay - ny * ax;
    const s = Math.hypot(sx, sy, sz);
    sx /= s;
    sy /= s;
    sz /= s;
    const tx = ny * sz - nz * sy, ty = nz * sx - nx * sz, tz = nx * sy - ny * sx;
    const down = distance + UNDER;
    ends[v] = WAYS.every(([a, b]) => sampleField(
      field,
      x - nx * down + AROUND * (a * sx + b * tx),
      y - ny * down + AROUND * (a * sy + b * ty),
      z - nz * down + AROUND * (a * sz + b * tz),
    ) > 0) ? 2 : 0;
  }
  const around = grid.cells[0];
  for (let v = 0; v < ends.length; v++) {
    if (ends[v] !== 2) continue;
    const i = v % around;
    for (let row = v - i - around; row <= v - i + around; row += around) {
      if (row < 0 || row >= ends.length) continue;
      for (let di = -1; di <= 1; di++) ends[row + ((i + di + around) % around)] ||= 1;
    }
  }
  return ends;
}
