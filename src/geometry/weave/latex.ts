// A closed sheet: the whole tile counts as thread. The height holds a faint, smooth grain for the highlights.

import { WEAVE_TILE_SIZE } from '../../contracts/weave';

export function latex(): Uint8Array {
  const size = WEAVE_TILE_SIZE;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Whole waves per tile, so that the grain repeats.
      const u = (2 * Math.PI * (x + 0.5)) / size;
      const v = (2 * Math.PI * (y + 0.5)) / size;
      const grain = (Math.sin(u + 2 * v) + Math.sin(2 * u - v + 1) + Math.sin(3 * u + v + 2) * 0.6 + Math.sin(2 * u + 3 * v + 4) * 0.4) / 3;
      data[(y * size + x) * 4 + 1] = Math.round(128 + 24 * grain);
    }
  }
  return data;
}
