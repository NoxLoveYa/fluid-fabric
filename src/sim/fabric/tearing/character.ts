// How each fabric tears. Every number that gives a fabric its own character is in this table.

import type { FabricType } from '../../../contracts/settings';

/** The loose threads that a torn rim leaves. */
export interface LooseThreads {
  /** Share of the vertices of a rim that a thread hangs from. */
  readonly share: number;
  /** Shortest and longest thread, in world units. */
  readonly length: readonly [number, number];
  readonly radius: number;
}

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
  /** 1 when a rip runs as a ladder along v. */
  readonly ladder: boolean;
  /** Push that rolls a torn rim back, in units per second squared. */
  readonly curl: number;
  /** Share of its length that a thread of a torn rim draws in. */
  readonly shrink: number;
  /**
   * How tight the fabric is: the share of its length that a thread draws in where the cloth has come loose around a
   * tear, which sets how far a hole or a cut gapes.
   */
  readonly draw: number;
  /** How much less loose each ring of vertices around a tear is, of 127: the lower, the farther the cloth comes loose. */
  readonly ring: number;
  readonly threads: LooseThreads;
}

export const TEAR_CHARACTERS: Record<FabricType, TearCharacter> = {
  fishnet: { strength: 1, carry: 0.62, reach: 30, rate: 7, ragged: 0.15, ladder: false, curl: 6, shrink: 0.08, draw: 0.25, ring: 10,
    threads: { share: 0.85, length: [0.03, 0.09], radius: 0.005 } },
  latex: { strength: 1.01, carry: 0.5, reach: 45, rate: 40, ragged: 0.03, ladder: false, curl: 14, shrink: 0.1, draw: 0.3, ring: 9,
    threads: { share: 0, length: [0, 0], radius: 0 } },
  nylon: { strength: 1.22, carry: 0.48, reach: 60, rate: 14, ragged: 0.05, ladder: true, curl: 4, shrink: 0.06, draw: 0.2, ring: 11,
    threads: { share: 0.12, length: [0.02, 0.07], radius: 0.0009 } },
  knit: { strength: 0.8, carry: 0.68, reach: 18, rate: 8, ragged: 0.35, ladder: false, curl: 3, shrink: 0.05, draw: 0.14, ring: 12,
    threads: { share: 0.45, length: [0.025, 0.1], radius: 0.003 } },
  lace: { strength: 1.02, carry: 0.65, reach: 28, rate: 10, ragged: 0.3, ladder: false, curl: 5, shrink: 0.07, draw: 0.18, ring: 12,
    threads: { share: 0.75, length: [0.025, 0.09], radius: 0.0016 } },
};

/** Below this, a rip would run by itself on the pretension of the fabric. */
const LEAST_CARRY = 1.45;
/** Times the limit: what it takes to go on with a rip that is as long as its reach. */
const STOP = 1.5;

/** Length over rest length above which a thread gives: whole, beside a rip, and at the end of a long rip. */
export function tearLimits(tearStrength: number, { strength, carry }: TearCharacter) {
  const limit = (1.9 + 2.75 * tearStrength) * strength;
  return { limit, carry: Math.max(LEAST_CARRY, limit * carry), stop: limit * STOP };
}

/**
 * Least share of its normal towards the camera for cloth that a rip may start on. On a coarse grid a rip that starts
 * near the outline of an object opens under it, where the hole does not show.
 */
export function seenStart(tubeAround: number): number {
  return tubeAround <= 32 ? 0.6 : 0.35;
}
