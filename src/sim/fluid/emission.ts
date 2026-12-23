// The nozzle: the packed cross-section of the stream, how many of its layers are due, and which slots they take.
// No GPU here.

import { TIER_SPECS } from '../../contracts/quality';
import type { FluidId } from '../../contracts/settings';
import type { Vec3 } from '../../contracts/simulation';

/** Room for offsets in the `Emission` uniform of shaders/emit.wgsl. */
export const MAX_DISC = 96;
/** Four words, the nozzle, the direction, the offsets, and the motion of the nozzle. */
export const EMISSION_FLOATS = 16 + MAX_DISC * 4;
export const EMISSION_BYTES = EMISSION_FLOATS * 4;
const EMIT_WORKGROUP = 64;
/** A nozzle that moves farther than this in one substep, in spacings, has jumped to another arc: it leaves no trail. */
const JUMP = 4;
/** Farthest apart that two layers of a stream are, in spacings: farther, and it falls as separate clumps. */
const WIDEST_STEP = 2;

/**
 * Places of the particles of one layer, in units of the spacing, across a stream of the given radius. Narrow, so that
 * the stream leaves fast and falling stretches it less. The third number is how far ahead of the layer a particle runs.
 */
export function discOffsets(radius: number, spacing: number): [across: number, over: number, ahead: number][] {
  const reach = radius / spacing + 0.3;
  const side = Math.ceil(reach);
  const offsets: [number, number, number][] = [];
  for (let i = -side; i < side; i++) {
    for (let j = -side; j < side; j++) {
      const [x, z] = [i + 0.5, j + 0.5];
      if (Math.hypot(x, z) < reach) offsets.push([x, z, 0]);
    }
  }
  // The middle ones, when the stream is too wide for the uniform.
  offsets.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]) || Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
  offsets.forEach((offset, k) => { offset[2] = (k * 0.618034) % 1; });
  return offsets.slice(0, MAX_DISC);
}

/** The slots of the particles, filled in a circle of the size of the budget: new particles replace the oldest. */
export class SlotRing {
  private next = 0;
  /** Slots that may hold a particle: the first `used`. */
  used = 0;

  constructor(private size: number) {}

  get budget(): number {
    return this.size;
  }

  /** The first slot of `count` new particles. */
  take(count: number): number {
    const first = this.next;
    this.used = first + count >= this.size ? this.size : Math.max(this.used, first + count);
    this.next = (first + count) % this.size;
    return first;
  }

  /** Returns the range of slots that has fallen out of the ring and must be emptied, if any. */
  resize(size: number): [from: number, to: number] | null {
    this.size = size;
    if (size > 0) this.next %= size;
    else this.next = 0;
    if (this.used <= size) return null;
    const emptied: [number, number] = [size, this.used];
    this.used = size;
    return emptied;
  }

  clear(): void {
    this.next = 0;
    this.used = 0;
  }
}

export interface Stream {
  readonly position: Vec3;
  /** Unit vector along which the fluid leaves the nozzle. */
  readonly direction: Vec3;
  readonly fluid: FluidId;
  /** Index into FLUID_IDS. */
  readonly kind: number;
  readonly radius: number;
  readonly speed: number;
}

/** The stream a share of the way from one frame to the next. */
export function between(from: Stream, to: Stream, share: number): Stream {
  const mix = (a: number, b: number) => a + (b - a) * share;
  const direction = from.direction.map((d, k) => mix(d, to.direction[k]!)) as unknown as Vec3;
  const length = Math.hypot(...direction);
  return {
    ...to,
    position: from.position.map((p, k) => mix(p, to.position[k]!)) as unknown as Vec3,
    direction: length > 0.1 ? direction.map((d) => d / length) as unknown as Vec3 : to.direction,
    speed: mix(from.speed, to.speed),
  };
}

/**
 * The distance between two layers of a stream. A cross-section is a whole number of particles, so at one spacing each
 * tier would pour its own volume (at the default thickness, Medium half as much again as High). Layers this far apart
 * give each the volume that High pours. The CPU fallback, coarser than Low, keeps the rate it was tuned with.
 */
export function layerStep(radius: number, spacing: number): number {
  if (spacing > TIER_SPECS.low.particleSpacing) return spacing;
  const reference = TIER_SPECS.high.particleSpacing;
  const volume = (s: number) => discOffsets(radius, s).length * s ** 2;
  return spacing * Math.min(WIDEST_STEP, volume(spacing) / volume(reference));
}

export class Nozzle {
  /** Distance that the stream has travelled since its newest layer. */
  private travelled = 0;
  /** Where the nozzle was a substep ago, while the pour goes on. */
  private last: Vec3 | null = null;

  /** The pour ended; the next one starts with a whole layer at once. */
  stop(): void {
    this.travelled = 0;
    this.last = null;
  }

  /**
   * Writes the `Emission` uniform of one substep into `out` from float `at` on, and returns the number of workgroups,
   * 0 when no layer is due.
   */
  emit(out: ArrayBuffer, at: number, stream: Stream, ring: SlotRing, spacing: number, dt: number): number {
    const disc = discOffsets(stream.radius, spacing);
    const from = this.last ?? stream.position;
    this.last = stream.position;
    const moved = stream.position.map((p, k) => p - from[k]!);
    const drift = Math.hypot(...moved) > JUMP * spacing ? [0, 0, 0] : moved.map((m) => m / dt);
    this.travelled += stream.speed * dt;
    const step = layerStep(stream.radius, spacing);
    const layers = Math.floor(this.travelled / step);
    this.travelled -= layers * step;
    const count = Math.min(layers * disc.length, ring.budget);
    if (count === 0) return 0;

    const floats = new Float32Array(out, at * 4, EMISSION_FLOATS);
    const words = new Uint32Array(out, at * 4, EMISSION_FLOATS);
    words.set([ring.take(count), count, disc.length, stream.kind], 0);
    floats.set([...stream.position, stream.speed], 4);
    floats.set([...stream.direction, this.travelled], 8);
    const [across, over] = frameOf(stream.direction);
    disc.forEach(([x, z, ahead], i) => {
      const offset = across.map((a, k) => (a * x + over[k]! * z) * spacing);
      floats.set([...offset, ahead], 12 + i * 4);
    });
    floats.set([...drift, step], 12 + MAX_DISC * 4);
    return Math.ceil(count / EMIT_WORKGROUP);
  }
}

/** Two unit vectors across a direction. */
function frameOf([x, y, z]: Vec3): [Vec3, Vec3] {
  const [a, b, c]: Vec3 = Math.abs(y) < 0.9 ? [z, 0, -x] : [0, -z, y];
  const length = Math.hypot(a, b, c);
  const across: Vec3 = [a / length, b / length, c / length];
  return [across, [y * across[2] - z * across[1], z * across[0] - x * across[2], x * across[1] - y * across[0]]];
}
