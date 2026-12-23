// New particles from the nozzle: the ring of slots and the cross-section of the stream are those of the GPU
// (src/sim/fluid/emission.ts), and this does what src/sim/fluid/shaders/emit.wgsl does with its uniform.

import type { Vec3 } from '../../contracts/simulation';
import {
  between, EMISSION_BYTES, layerStep, MAX_DISC, Nozzle, SlotRing, type Stream,
} from '../../sim/fluid/emission';
import { ALIVE, GENERATION_MASK, GENERATION_ONE, type Particles, random } from './particles';
import type { Springs } from './springs';

export class Emitter {
  readonly ring: SlotRing;
  private readonly nozzle = new Nozzle();
  private readonly data = new ArrayBuffer(EMISSION_BYTES);
  private readonly words = new Uint32Array(this.data);
  private readonly floats = new Float32Array(this.data);
  /** The pour of the last frame with a substep. */
  private from: Stream | null = null;
  /** The slot that the next particle takes, as in the ring: the particles from here on are the oldest. */
  oldest = 0;

  constructor(capacity: number, private readonly spacing: number) {
    this.ring = new SlotRing(capacity);
  }

  /** A new size of the ring. Returns the slots that must be emptied, if any. */
  resize(size: number): [from: number, to: number] | null {
    this.oldest = size > 0 ? this.oldest % size : 0;
    return this.ring.resize(size);
  }

  stop(): void {
    this.nozzle.stop();
    this.from = null;
  }

  clear(): void {
    this.stop();
    this.ring.clear();
    this.oldest = 0;
  }

  /** The pour of this frame is over. */
  remember(pour: Stream): void {
    this.from = pour;
  }

  /**
   * The particles of substep `i` of `substeps`, `dt` seconds each. A moving nozzle leaves them along the whole path
   * since the last frame.
   */
  emit(
    particles: Particles, springs: Springs, pour: Stream, i: number, substeps: number, dt: number, gravity: Vec3, seed: number,
  ): boolean {
    const { data, words, floats, spacing, ring } = this;
    const stream = between(this.from ?? pour, pour, (i + 1) / substeps);
    if (this.nozzle.emit(data, 0, stream, ring, spacing, dt) === 0) return false;
    const [first, count, layer, kind] = [words[0]!, words[1]!, words[2]!, words[3]!];
    this.oldest = (first + count) % ring.budget;
    const speed = floats[7]!;
    const travelled = floats[11]!;
    const step = layerStep(stream.radius, spacing);
    const drift = 12 + MAX_DISC * 4;
    const { position, velocity, mass, flags } = particles;
    for (let k = 0; k < count; k++) {
      const slot = (first + k) % ring.budget;
      // Every particle of the cross-section runs ahead of its layer by its own share of the step, so that the
      // falling stream stretches into an even thread instead of rings.
      const offset = 12 + (k % layer) * 4;
      const along = travelled + (Math.floor(k / layer) + floats[offset + 3]!) * step;
      // A particle born this far down the stream has been falling since it passed the nozzle.
      const age = along / Math.max(speed, 0.1);
      for (let axis = 0; axis < 3; axis++) {
        const jitter = (random((slot ^ seed) + Math.imul(axis, 0x9e3779b9)) - 0.5) * 0.1 * spacing;
        position[slot * 3 + axis] = floats[4 + axis]! - age * floats[drift + axis]! + floats[8 + axis]! * along
          + 0.5 * age * age * gravity[axis]! + floats[offset + axis]! + jitter;
        velocity[slot * 3 + axis] = floats[8 + axis]! * speed + age * gravity[axis]!;
      }
      springs.drop(slot);
      mass[slot] = 1;
      // The new generation lets the springs that pointed here notice that their partner was replaced.
      flags[slot] = ALIVE | ((flags[slot]! + GENERATION_ONE) & GENERATION_MASK) | kind;
    }
    return true;
  }
}
