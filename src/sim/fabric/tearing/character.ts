// How each fabric tears. Every number that gives a fabric its own character is in this table.

import type { FabricType } from '../../../contracts/settings';

export interface TearCharacter {
  /** Times the limit of the tear strength setting. */
  readonly strength: number;
  /** Times the limit beside a broken thread, under 1: the lower, the farther a rip runs. */
  readonly carry: number;
  /** Broken threads of one stroke after which the rip needs much more to go on: how long rips get. */
  readonly reach: number;
  /** Damage per second at twice the limit, as a share of what breaks a thread. */
  readonly rate: number;
  /** Spread of the strength of the threads beside a rip: a high one frays. */
  readonly ragged: number;
  /** 1 when rips run along v only. */
  readonly ladder: boolean;
  /** Push that rolls a torn rim back, in units per second squared. */
  readonly curl: number;
  /** Share of its length that a thread of a torn rim draws in. */
  readonly shrink: number;
}

export const TEAR_CHARACTERS: Record<FabricType, TearCharacter> = {
  fishnet: { strength: 1, carry: 0.62, reach: 30, rate: 7, ragged: 0.15, ladder: false, curl: 6, shrink: 0.08 },
  latex: { strength: 1.01, carry: 0.5, reach: 45, rate: 40, ragged: 0.03, ladder: false, curl: 14, shrink: 0.1 },
  nylon: { strength: 1.1, carry: 0.48, reach: 60, rate: 14, ragged: 0.05, ladder: true, curl: 4, shrink: 0.06 },
  knit: { strength: 0.86, carry: 0.68, reach: 18, rate: 8, ragged: 0.35, ladder: false, curl: 3, shrink: 0.05 },
  lace: { strength: 1.02, carry: 0.65, reach: 28, rate: 10, ragged: 0.3, ladder: false, curl: 5, shrink: 0.07 },
};

/** Below this, a rip would run by itself on the pretension of the fabric. */
const LEAST_CARRY = 1.45;
/** Times the limit: what it takes to go on with a rip that is as long as its reach. */
const STOP = 1.5;

/** Length over rest length above which a thread gives: whole, beside a rip, and at the end of a long rip. */
export function tearLimits(tearStrength: number, { strength, carry }: TearCharacter) {
  const limit = (1.35 + 2.75 * tearStrength) * strength;
  return { limit, carry: Math.max(LEAST_CARRY, limit * carry), stop: limit * STOP };
}
