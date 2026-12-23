// Measures of gates G5 and G6. They work on positions and pictures, not on the solver's own flags.

import { percentile } from '../helpers/meshMeasures';

/** Size of the flat patch scene and its vertices per side. */
export interface Patch {
  readonly size: number;
  readonly vertices: number;
}

/** Height of the patch surface under a point, from its nearest vertex. `fabric` is vec4. */
export function surfaceBelow(fabric: ArrayLike<number>, patch: Patch, x: number, z: number): number {
  const index = (v: number) => Math.max(0, Math.min(patch.vertices - 1, Math.round((v / patch.size + 0.5) * (patch.vertices - 1))));
  return fabric[(index(x) * patch.vertices + index(z)) * 4 + 1]!;
}

/** Height of a body of fluid on the patch: from its 2nd to its 98th percentile above the surface. */
export function heightOnPatch(points: ArrayLike<number>, fabric: ArrayLike<number>, patch: Patch): number {
  const heights: number[] = [];
  for (let i = 0; i < points.length; i += 4) heights.push(points[i + 1]! - surfaceBelow(fabric, patch, points[i]!, points[i + 2]!));
  return percentile(heights, 0.98) - percentile(heights, 0.02);
}

/**
 * How far below the patch the fluid that still hangs on it reaches. Fluid hangs on when a chain leads
 * from the patch to it: particles within one kernel radius of each other, or joined by a spring, which
 * is drawn as a capsule. `position` is vec4 over all slots; `springs` holds eight vec2u per slot.
 */
export function hangingReach(
  position: ArrayLike<number>, alive: ArrayLike<number>, springs: Uint32Array,
  fabric: ArrayLike<number>, patch: Patch, spacing: number,
): number {
  const h = 2.2 * spacing;
  const count = alive.length;
  const depth = (i: number) => surfaceBelow(fabric, patch, position[i * 4]!, position[i * 4 + 2]!) - position[i * 4 + 1]!;
  const links: number[][] = Array.from({ length: count }, () => []);
  const cells = new Map<string, number[]>();
  const cell = (i: number) => [0, 1, 2].map((k) => Math.floor(position[i * 4 + k]! / h));
  for (let i = 0; i < count; i++) {
    if (!alive[i]) continue;
    const key = cell(i).join();
    const list = cells.get(key);
    if (list) list.push(i);
    else cells.set(key, [i]);
    for (let k = 0; k < 8; k++) {
      const word = springs[(i * 8 + k) * 2]!;
      const j = word & 0xffff;
      // A spring to a slot that was taken again is dropped by the next update; the run fills no ring.
      if (word !== 0 && alive[j]) {
        links[i]!.push(j);
        links[j]!.push(i);
      }
    }
  }
  const reached = new Uint8Array(count);
  const open: number[] = [];
  for (let i = 0; i < count; i++) {
    if (alive[i] && Math.abs(depth(i)) < 1.5 * spacing) {
      reached[i] = 1;
      open.push(i);
    }
  }
  let reach = 0;
  const visit = (j: number) => {
    if (reached[j]) return;
    reached[j] = 1;
    open.push(j);
  };
  while (open.length > 0) {
    const i = open.pop()!;
    reach = Math.max(reach, depth(i));
    links[i]!.forEach(visit);
    const [x, y, z] = cell(i);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const j of cells.get([x! + dx, y! + dy, z! + dz].join()) ?? []) {
            const d = Math.hypot(position[j * 4]! - position[i * 4]!, position[j * 4 + 1]! - position[i * 4 + 1]!, position[j * 4 + 2]! - position[i * 4 + 2]!);
            if (d < h) visit(j);
          }
        }
      }
    }
  }
  return reach;
}

/** Covered pixels of each row of a mask, where `mask[y * width + x]` is above 0 for fluid. */
export function rowWidths(mask: ArrayLike<number>, width: number): number[] {
  const rows: number[] = [];
  for (let y = 0; y * width < mask.length; y++) {
    let covered = 0;
    for (let x = 0; x < width; x++) if (mask[y * width + x]! > 0) covered++;
    rows.push(covered);
  }
  return rows;
}

/** Standard deviation divided by mean. */
export function variation(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length) / mean;
}
