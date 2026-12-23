// The cells under the path of the cut tool, from the places where its pointer hits the fabric.

import type { Vec3 } from '../../../contracts/simulation';

export interface CutGrid {
  readonly cells: readonly [number, number];
  readonly closedV: boolean;
  /** World size of one cell, around and along. */
  readonly cellSize: readonly [number, number];
}

/** One hit of the cut tool: in cells of the grid, and in the world. */
export interface CutPoint {
  readonly at: readonly [number, number];
  readonly position: Vec3;
}

/** Farthest that two hits of one stroke are joined; beyond it the pointer has jumped. */
const JUMP = 0.35;

/**
 * The indices of the cells from one hit to the next, each sharing a side with the one before, so that the cut separates
 * the two sides. Two hits that are near in space but far along the cloth are on different strands of the object, and
 * only the second is cut.
 */
export function cutCells(from: CutPoint | null, to: CutPoint, { cells: [around, along], closedV, cellSize }: CutGrid): number[] {
  const index = (i: number, j: number) => {
    const column = ((i % around) + around) % around;
    const row = closedV ? ((j % along) + along) % along : Math.min(along - 1, Math.max(0, j));
    return row * around + column;
  };
  const end = [Math.floor(to.at[0]), Math.floor(to.at[1])] as const;
  if (!from) return [index(...end)];

  const delta = (a: number, b: number, size: number, wraps: boolean) => {
    const d = b - a;
    return wraps ? d - size * Math.round(d / size) : d;
  };
  const du = delta(from.at[0], to.at[0], around, true);
  const dv = delta(from.at[1], to.at[1], along, closedV);
  const world = Math.hypot(...from.position.map((p, k) => to.position[k]! - p));
  if (world > JUMP || Math.hypot(du * cellSize[0], dv * cellSize[1]) > 2.5 * world + 0.08) return [index(...end)];

  // A walk over every cell that the straight line passes through, one side at a time (Amanatides and Woo).
  let i = Math.floor(from.at[0]);
  let j = Math.floor(from.at[1]);
  const stepI = Math.sign(du);
  const stepJ = Math.sign(dv);
  let nextI = du === 0 ? Infinity : (du > 0 ? i + 1 - from.at[0] : from.at[0] - i) / Math.abs(du);
  let nextJ = dv === 0 ? Infinity : (dv > 0 ? j + 1 - from.at[1] : from.at[1] - j) / Math.abs(dv);
  const path = [index(i, j)];
  while (Math.min(nextI, nextJ) <= 1) {
    if (nextI < nextJ) {
      i += stepI;
      nextI += 1 / Math.abs(du);
    } else {
      j += stepJ;
      nextJ += 1 / Math.abs(dv);
    }
    path.push(index(i, j));
  }
  return path;
}
