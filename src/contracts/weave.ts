// file: src/contracts/weave.ts
import type { FabricType } from './settings';

export const WEAVE_TILE_SIZE = 256;
export const COVERAGE_STEPS = 64;

/**
 * One repeat of the weave, RGBA8, row-major, repeating on both axes.
 * R: distance to the nearest thread centre line, where 0 is the centre and 1 is half a cell away, times FINENESS.
 * G: thread height, where 0 is the under-thread and 1 is the over-thread.
 * B: thread direction as angle / PI, measured from the +u axis.
 * A: motif fill for lace, which is 0 in the net and 1 inside a dense motif. It is 0 for other types.
 */
export interface WeaveTile {
  readonly type: FabricType;
  readonly size: typeof WEAVE_TILE_SIZE;
  readonly data: Uint8Array;
  /** coverage[i] is the share of the tile whose R is below i / (COVERAGE_STEPS - 1). */
  readonly coverage: Float32Array;
}
export type BuildWeaveTile = (type: FabricType) => WeaveTile;

/**
 * Channel R of a tile is `2 * fineness * distance`, with the distance in repeats. Above 1 the threads are drawn
 * thinner for the same thickness setting, which leaves room for detail inside one repeat.
 */
export const FINENESS: Readonly<Record<FabricType, number>> = { nylon: 2.4, fishnet: 1, lace: 5, knit: 6, latex: 1 };

/** Whole repeats around and along the fabric, so that the pattern closes without a seam. */
export function weaveCells(uvWorldSize: readonly [number, number], netSize: number): [number, number] {
  return [
    Math.max(3, Math.round(uvWorldSize[0] / netSize)),
    Math.max(3, Math.round(uvWorldSize[1] / netSize)),
  ];
}

/**
 * Half width of a thread in the unit of tile channel R. That unit grows with the stretch, so the exponent 1.5 makes a
 * thread thinner in world units by the square root of the stretch, which keeps its volume.
 */
export function threadHalfWidth(threadThickness: number, strainU: number, strainV: number): number {
  const stretch = Math.max(0.25, Math.sqrt(Math.max(0, strainU * strainV)));
  return Math.min(1, threadThickness / stretch ** 1.5);
}

/**
 * Distance in world units from a point to the edge of the nearest thread. Negative means on a thread.
 * Latex is always closed. Lace motifs (A above 0.5) are always closed.
 */
export function openingClearance(
  tileR: number, tileA: number, type: FabricType, netSize: number,
  halfWidth: number, strainU: number, strainV: number,
): number {
  if (type === 'latex' || tileA > 0.5) return -0.5 * netSize;
  return (tileR - halfWidth) * 0.5 * netSize * Math.min(strainU, strainV) / FINENESS[type];
}
