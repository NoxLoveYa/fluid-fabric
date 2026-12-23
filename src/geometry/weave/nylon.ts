// Fine warp knit: wavy courses in turn that almost touch, which leaves rows of small hexagonal openings.

import { FINENESS } from '../../contracts/weave';
import { curve, ThreadField } from './threadField';

export function nylon(): Uint8Array {
  const field = new ThreadField(FINENESS.nylon);
  for (const [middle, side] of [[0.25, 1], [0.75, -1]] as const) {
    field.thread(curve((u) => [u, middle + side * 0.19 * Math.cos(2 * Math.PI * u), 0.5 + 0.5 * side * Math.sin(2 * Math.PI * u)]));
  }
  return field.encode();
}
