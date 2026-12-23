// Draws thread centre lines into one repeat of a weave. Everything wraps around, so a tile has no seam.
// Coordinates are in tiles: (0, 0) to (1, 1) is one repeat.

import { WEAVE_TILE_SIZE } from '../../contracts/weave';

/** u, v and the height of the thread there, from 0 (under) to 1 (over). */
export type ThreadPoint = readonly [number, number, number];

export class ThreadField {
  /** Distance to the nearest centre line in tiles, up to `reach`. */
  readonly distance: Float32Array;
  /** Where channel R saturates, so that nothing farther from a thread has to be drawn. */
  private readonly reach: number;
  readonly height = new Float32Array(WEAVE_TILE_SIZE ** 2);
  /** Direction of the thread in radians from +u. */
  readonly direction = new Float32Array(WEAVE_TILE_SIZE ** 2);
  private readonly key = new Float32Array(WEAVE_TILE_SIZE ** 2).fill(Infinity);

  constructor(private readonly fineness: number) {
    this.reach = 0.5 / fineness;
    this.distance = new Float32Array(WEAVE_TILE_SIZE ** 2).fill(this.reach);
  }

  /**
   * Adds a line through the points. `offset` is added to its distance: above 0 the thread looks thinner than the
   * others, below 0 thicker.
   */
  thread(points: readonly ThreadPoint[], offset = 0): void {
    const size = WEAVE_TILE_SIZE;
    const wrap = (value: number) => ((value % size) + size) % size;
    const reach = this.reach - offset;
    for (let s = 0; s + 1 < points.length; s++) {
      const [au, av, ah] = points[s]!;
      const [bu, bv, bh] = points[s + 1]!;
      const du = bu - au;
      const dv = bv - av;
      const squared = du * du + dv * dv || 1e-12;
      const angle = Math.atan2(dv, du);
      for (let y = Math.floor((Math.min(av, bv) - reach) * size); y <= (Math.max(av, bv) + reach) * size; y++) {
        const pv = (y + 0.5) / size - av;
        for (let x = Math.floor((Math.min(au, bu) - reach) * size); x <= (Math.max(au, bu) + reach) * size; x++) {
          const pu = (x + 0.5) / size - au;
          const t = Math.min(1, Math.max(0, (pu * du + pv * dv) / squared));
          const distance = Math.max(0, Math.hypot(pu - t * du, pv - t * dv) + offset);
          const at = wrap(y) * size + wrap(x);
          if (distance < this.distance[at]!) this.distance[at] = distance;
          const height = ah + (bh - ah) * t;
          // Where two threads are about equally near, the upper one is seen.
          const key = distance - 0.08 * height;
          if (key >= this.key[at]!) continue;
          this.key[at] = key;
          this.height[at] = height;
          this.direction[at] = angle;
        }
      }
    }
  }

  /** RGBA8 in the layout of a weave tile. `fill` marks the texels of a dense motif, which count as thread. */
  encode(fill?: Uint8Array): Uint8Array {
    const data = new Uint8Array(WEAVE_TILE_SIZE ** 2 * 4);
    for (let i = 0; i < this.distance.length; i++) {
      const turns = this.direction[i]! / Math.PI;
      // 255 is left out, so that the coverage reaches 1 at the last step.
      data[i * 4] = fill?.[i] ? 0 : Math.round(Math.min(254 / 255, 2 * this.fineness * this.distance[i]!) * 255);
      data[i * 4 + 1] = Math.round(this.height[i]! * 255);
      data[i * 4 + 2] = Math.round((turns - Math.floor(turns)) * 255);
      data[i * 4 + 3] = fill?.[i] ? 255 : 0;
    }
    return data;
  }
}

/** `count` segments of a curve given for t from 0 to 1. */
export function curve(at: (t: number) => ThreadPoint, count = 96): ThreadPoint[] {
  return Array.from({ length: count + 1 }, (_, i) => at(i / count));
}
