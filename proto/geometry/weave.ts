// The fishnet tile and the TypeScript reference of the two weave functions in docs/CONTRACTS.md.

import type { FabricKind } from '../config';

export const WEAVE_TILE_SIZE = 256;

/**
 * RGBA8 tile. R is the distance to the nearest thread centre line, 1 being half a cell.
 * The threads run along both diagonals of the tile, so one repeat holds one whole diamond.
 */
export function fishnetTile(): Uint8Array<ArrayBuffer> {
  const size = WEAVE_TILE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const fromInteger = (x: number) => Math.abs(x - Math.round(x));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const d = Math.min(fromInteger(u + v), fromInteger(u - v)) / Math.SQRT2;
      data.set([Math.round(Math.min(1, d / 0.5) * 255), 255, 0, 0], (y * size + x) * 4);
    }
  }
  return data;
}

export function threadHalfWidth(threadThickness: number, strainU: number, strainV: number): number {
  const stretch = Math.max(0.25, Math.sqrt(Math.max(0, strainU * strainV)));
  return Math.min(1, threadThickness / Math.sqrt(stretch));
}

export function openingClearance(
  tileR: number, tileA: number, type: FabricKind, netSize: number,
  halfWidth: number, strainU: number, strainV: number,
): number {
  if (type === 'latex' || tileA > 0.5) return -0.5 * netSize;
  return (tileR - halfWidth) * 0.5 * netSize * Math.min(strainU, strainV);
}

export function weaveCells(uvWorldSize: readonly [number, number], netSize: number): [number, number] {
  return [Math.max(3, Math.round(uvWorldSize[0] / netSize)), Math.max(3, Math.round(uvWorldSize[1] / netSize))];
}
