// Cloth does not take fluid up evenly: each deposit lands a little off its particle, by smooth noise that is fixed on
// the fabric. The CPU port of src/sim/coupling/maps/uneven.wgsl, with the same patches.

import { random } from '../../fluid/particles';

/** Two sizes of patch: how far across one is, and how far it shifts a deposit at most, in world units. */
const PATCH = [0.24, 0.075] as const;
const GRAIN = [0.07, 0.03] as const;
/** A patch is this much longer in the direction of its shift than across it. */
const LONG = 4;

/** Smooth noise from -1 to 1 with `countU` by `countV` cells over the whole map, so that it has no seam. */
function wave(u: number, v: number, countU: number, countV: number, salt: number): number {
  const x = u * countU, y = v * countV;
  const i = Math.floor(x), j = Math.floor(y);
  const s = x - i, t = y - j;
  const fx = s * s * (3 - 2 * s), fy = t * t * (3 - 2 * t);
  const corner = (a: number, b: number) =>
    random((Math.imul(a % countU, 73856093) ^ Math.imul(b % countV, 19349663) ^ salt) >>> 0);
  const low = corner(i, j) + (corner(i + 1, j) - corner(i, j)) * fx;
  const high = corner(i, j + 1) + (corner(i + 1, j + 1) - corner(i, j + 1)) * fx;
  return 2 * (low + (high - low) * fy) - 1;
}

/** Where the fabric takes up what a particle leaves at (u, v) of a map that is `worldU` by `worldV` at rest. */
export function uneven(u: number, v: number, worldU: number, worldV: number, closedV: boolean): [number, number] {
  let du = 0, dv = 0;
  for (const [[across, reach], salt] of [[PATCH, 61], [GRAIN, 67]] as const) {
    const count = (world: number, size: number) => Math.max(1, Math.round(world / size));
    du += reach * wave(u, v, count(worldU, across * LONG), count(worldV, across), salt);
    dv += reach * wave(u, v, count(worldU, across), count(worldV, across * LONG), salt + 1);
  }
  // Nothing is pushed over an open end.
  if (!closedV) dv *= Math.min(1, Math.max(0, (Math.min(v, 1 - v) * worldV) / (PATCH[1] + GRAIN[1])));
  const wrap = (x: number) => x - Math.floor(x);
  return [wrap(u + du / worldU), closedV ? wrap(v + dv / worldV) : v + dv / worldV];
}
