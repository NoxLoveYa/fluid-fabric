import { WEAVE_TILE_SIZE } from '../../contracts/weave';

/** The threads run along both diagonals of the tile, so one repeat holds one whole diamond. */
export function fishnet(): Uint8Array {
  const size = WEAVE_TILE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const fromInteger = (x: number) => Math.abs(x - Math.round(x));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const falling = fromInteger(u + v) / Math.SQRT2;
      const rising = fromInteger(u - v) / Math.SQRT2;
      // The threads cross at (0, 0) and at (0.5, 0.5), and swap between over and under there.
      const over = 0.5 + 0.5 * Math.cos(2 * Math.PI * u);
      const isFalling = falling < rising;
      data.set([
        Math.round(Math.min(1, 2 * Math.min(falling, rising)) * 255),
        Math.round((isFalling ? over : 1 - over) * 255),
        Math.round((isFalling ? 0.75 : 0.25) * 255),
        0,
      ], (y * size + x) * 4);
    }
  }
  return data;
}
