import type { FabricType } from '../../contracts/settings';

/**
 * Channel R of a tile is `2 * fineness * distance`, with the distance in repeats. Above 1 the threads are drawn
 * thinner for the same thickness setting, which leaves room for detail inside one repeat. A distance that
 * `openingClearance` returns for such a tile is that many times the true one.
 */
export const FINENESS: Readonly<Record<FabricType, number>> = { nylon: 2.4, fishnet: 1, lace: 5, knit: 6, latex: 1 };
