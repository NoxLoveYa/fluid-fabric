// The particles as typed arrays. A particle keeps its slot for its whole life; the solver works on a copy in cell order.

// The bits of a flags word, as src/sim/fluid/shaders/common.wgsl and coupling/common.wgsl have them.
export const FLUID_MASK = 3;
export const SIDE_SHIFT = 2;
export const SIDE_MASK = 12;
export const ON_FABRIC = 16;
export const ON_OBJECT = 32;
export const ALIVE = 64;
export const REACHED_OBJECT = 128;
export const CROSSED = 256;
export const NEAR_FABRIC = 512;
export const TOUCHED_FABRIC = 1024;
export const ADHERES = 2048;
export const SPLATTER = 4096;
export const HIT = 8192;
export const SEEPING = 16384;
export const GENERATION_ONE = 0x10000;
export const GENERATION_MASK = 0xff0000;

/** Kernel radius in particle spacings. Below the 2.2 of the GPU: a quarter fewer pairs to visit. */
export const KERNEL = 2;

export class Particles {
  // By slot.
  readonly position: Float64Array;
  /** Mass share: 1 whole, less for a speck, 0 is dead. */
  readonly mass: Float64Array;
  readonly velocity: Float64Array;
  readonly flags: Uint32Array;
  /** Cell order index of a slot in the present substep, or -1. */
  readonly sorted: Int32Array;

  // In cell order, of the present substep.
  live = 0;
  readonly slot: Int32Array;
  /** Position at the start of the substep. */
  readonly start: Float64Array;
  /** Predicted, then corrected position. */
  readonly x: Float64Array;
  /** New velocity. */
  readonly v: Float64Array;
  readonly share: Float64Array;
  readonly bits: Uint32Array;
  /** Correction of one iteration. */
  readonly delta: Float64Array;

  constructor(readonly capacity: number) {
    const vectors = () => new Float64Array(capacity * 3);
    this.position = vectors();
    this.mass = new Float64Array(capacity);
    this.velocity = vectors();
    this.flags = new Uint32Array(capacity);
    this.sorted = new Int32Array(capacity).fill(-1);
    this.slot = new Int32Array(capacity);
    this.start = vectors();
    this.x = vectors();
    this.v = vectors();
    this.share = new Float64Array(capacity);
    this.bits = new Uint32Array(capacity);
    this.delta = vectors();
  }

  clear(): void {
    this.live = 0;
    this.mass.fill(0);
    this.sorted.fill(-1);
  }
}

/** A number from 0 to 1 for a whole number, the hash of the shaders. */
export function random(n: number): number {
  let x = (Math.imul(n, 747796405) + 2891336453) >>> 0;
  x = Math.imul((x >>> ((x >>> 28) + 4)) ^ x, 277803737) >>> 0;
  return (((x >>> 22) ^ x) >>> 0) / 4294967295;
}
