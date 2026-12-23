// The weight of wet fabric from the maps (maps/weight.wgsl): each vertex takes the mean of four places around it of its
// moisture and, a little, of the film on top.

import type { CpuMaps } from './maps';

/** A soaked vertex weighs this much more. */
const WET_WEIGHT = 0.8;
/** Film of this thickness counts as soaked. */
const FILM_FULL = 0.004;
/** Share of the film in how wet a place is; the rest is the moisture in the fibres. */
const FILM_PART = 0.1;

export function weigh(maps: CpuMaps): void {
  const { width, height, texels, closedV, moisture, film } = maps;
  const { columns, rows, weight } = maps.fabric;
  // 0.3 of a cell to each side of the vertex.
  const low = Math.floor(-0.3 * texels);
  const high = Math.floor(0.3 * texels);
  const row = (y: number) => (closedV ? (y + height) % height : Math.min(height - 1, Math.max(0, y)));
  for (let j = 0; j < rows; j++) {
    const below = row(j * texels + low) * width;
    const above = row(j * texels + high) * width;
    for (let i = 0; i < columns; i++) {
      const left = (i * texels + low + width) % width;
      const right = (i * texels + high + width) % width;
      const a = below + left, b = below + right, c = above + left, d = above + right;
      const water = moisture[a * 2]! + moisture[b * 2]! + moisture[c * 2]! + moisture[d * 2]!;
      const top = Math.min(film[a * 4 + 3]! / FILM_FULL, 1) + Math.min(film[b * 4 + 3]! / FILM_FULL, 1)
        + Math.min(film[c * 4 + 3]! / FILM_FULL, 1) + Math.min(film[d * 4 + 3]! / FILM_FULL, 1);
      const wet = (water + (top - water) * FILM_PART) / 4;
      weight[j * columns + i] = WET_WEIGHT * Math.min(wet, 1);
    }
  }
}
