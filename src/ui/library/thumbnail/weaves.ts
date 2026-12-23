// How much of the object each fabric covers at one place, from 0 to 1.

import type { FabricType } from '../../../contracts/settings';

const near = (value: number) => Math.abs(value - Math.round(value));
const edge = (distance: number, half: number, blur: number) => Math.min(1, Math.max(0, (half - distance) / blur + 0.5));

export interface Weave {
  readonly type: FabricType;
  /** Cells around and along. */
  readonly cells: readonly [number, number];
  readonly thread: number;
}

/** `u` and `v` run from 0 to 1 over the fabric, `pixel` is the size of a pixel in cells. */
export function coverage({ type, cells, thread }: Weave, u: number, v: number, pixel: number): number {
  const x = u * cells[0];
  const y = v * cells[1];
  const blur = Math.max(0.04, pixel);
  switch (type) {
    case 'latex': return 1;
    case 'nylon': return 1;
    case 'fishnet': return edge(Math.min(near(x + y), near(x - y)) * Math.SQRT2, Math.max(thread, 0.09), blur * 1.4);
    case 'lace': {
      // A flower in every second field, on a fine net.
      const net = edge(Math.min(near(3 * x + 3 * y), near(3 * x - 3 * y)) / 3, 0.035, blur);
      const [cx, cy] = [x - Math.round(x), y - Math.round(y)];
      const angle = Math.atan2(cy, cx);
      const petal = 0.27 + 0.13 * Math.cos(6 * angle);
      const r = Math.hypot(cx, cy);
      const flower = edge(r, petal, blur) * (1 - 0.75 * edge(Math.abs(r - 0.13), 0.022, blur));
      const [dx, dy] = [near(x + 0.5), near(y + 0.5)];
      return Math.max(net, flower, edge(Math.hypot(dx, dy), 0.12, blur));
    }
    case 'knit': {
      // Columns of V stitches. The dark gaps between them make the rib.
      const side = x - Math.floor(x) - 0.5;
      const rise = y - Math.abs(side) * 1.1;
      return 0.45 + 0.55 * edge(near(rise), 0.36, blur) * edge(Math.abs(Math.abs(side) - 0.25), 0.21, blur);
    }
  }
}
