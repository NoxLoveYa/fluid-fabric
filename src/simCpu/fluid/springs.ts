// Breakable springs with plastic flow, as src/sim/fluid/shaders/springs.wgsl has them. A particle owns up to eight,
// kept by slot, so they outlive the sorting. The particle in the lower slot owns the spring of a pair. One pass per
// substep looks after the springs and applies their corrections.

import type { FluidNumbers } from '../../sim/fluid/fluidParams';
import type { Neighbours } from './neighbours';
import {
  FLUID_MASK, GENERATION_MASK, type Particles, REACHED_OBJECT, SIDE_MASK, SPLATTER, TOUCHED_FABRIC,
} from './particles';

const PER_PARTICLE = 8;
const USED = 0x1000000;
// In flight: faster than this, and it has not touched anything yet. Two particles in flight do not join: springs made in
// a falling stream would hold it back as it stretches, and gather it into beads.
const IN_FLIGHT_SPEED = 0.9;
/** Fastest that two particles may move against each other and still join. */
const JOINING_SPEED = 0.5;
const FIRM_JOINING = 2.5;
const LANDED = REACHED_OBJECT | TOUCHED_FABRIC;

/** Particles of different fluids, or on different sides of the fabric, never hold on to each other. */
function apart(a: number, b: number): boolean {
  const x = a & SIDE_MASK;
  const y = b & SIDE_MASK;
  return ((a ^ b) & FLUID_MASK) !== 0 || (x !== 0 && y !== 0 && x !== y);
}

export class Springs {
  /** By slot: partner slot, its generation and the used bit. The used places of a particle come first. */
  private readonly partner: Int32Array;
  private readonly rest: Float64Array;
  private readonly held: Uint8Array;
  /** By slot: whether a spring holds the particle, at either end. */
  readonly joined: Uint8Array;

  constructor(capacity: number) {
    const size = capacity * PER_PARTICLE;
    this.partner = new Int32Array(size);
    this.rest = new Float64Array(size);
    this.held = new Uint8Array(capacity);
    this.joined = new Uint8Array(capacity);
  }

  drop(slot: number): void {
    this.partner.fill(0, slot * PER_PARTICLE, (slot + 1) * PER_PARTICLE);
  }

  clear(): void {
    this.partner.fill(0);
  }

  /**
   * Once per substep: drop dead and overstretched springs, let rest lengths flow, and, when `create`, fill the free
   * places. Each spring moves both ends half of its correction, added to `particles.delta`.
   */
  step(
    particles: Particles, neighbours: Neighbours, fluids: readonly FluidNumbers[], spacing: number, create: boolean,
  ): void {
    const { partner, rest, held } = this;
    const { x, delta, bits, slot, velocity, sorted, live } = particles;
    const longest = 2.2 * spacing;
    const { joined } = this;
    joined.fill(0);
    let wanted = false;
    for (let i = 0; i < live; i++) {
      const s = slot[i]!;
      const flags = bits[i]!;
      const fluid = fluids[flags & FLUID_MASK]!;
      const first = s * PER_PARTICLE;
      let count = 0;
      if (fluid.springs && !(flags & SPLATTER)) {
        wanted = true;
        const stiff = fluid.springStiffness;
        const pull = Math.max(fluid.stringStiffness, stiff);
        const px = x[i * 3]!, py = x[i * 3 + 1]!, pz = x[i * 3 + 2]!;
        let sx = 0, sy = 0, sz = 0;
        for (let k = first; k < first + PER_PARTICLE; k++) {
          const name = partner[k]!;
          if (name === 0) break;
          const j = sorted[name & 0xffff]!;
          // The partner has died, or its slot was taken again.
          if (j < 0 || (bits[j]! & GENERATION_MASK) !== (name & GENERATION_MASK) || apart(flags, bits[j]!)) continue;
          const dx = x[j * 3]! - px, dy = x[j * 3 + 1]! - py, dz = x[j * 3 + 2]! - pz;
          const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const old = rest[k]!;
          if (r > fluid.springBreak * old) continue;
          // Never shorter than the spacing, or springs made in an impact hold the lump compressed.
          const flowed = old + (r - old) * fluid.springFlow;
          const next = flowed > longest ? longest : flowed < spacing ? spacing : flowed;
          partner[first + count] = name;
          rest[first + count] = next;
          count++;
          joined[s] = 1;
          joined[name & 0xffff] = 1;
          if (r < 1e-7) continue;
          // Elasticity pushes and pulls; stringiness only pulls, so it makes strings without bounce.
          const error = r - next;
          const half = (0.5 * (error > 0 ? pull : stiff) * error) / r;
          sx += dx * half;
          sy += dy * half;
          sz += dz * half;
          delta[j * 3] = delta[j * 3]! - dx * half;
          delta[j * 3 + 1] = delta[j * 3 + 1]! - dy * half;
          delta[j * 3 + 2] = delta[j * 3 + 2]! - dz * half;
        }
        delta[i * 3] = delta[i * 3]! + sx;
        delta[i * 3 + 1] = delta[i * 3 + 1]! + sy;
        delta[i * 3 + 2] = delta[i * 3 + 2]! + sz;
      }
      // The used places come first, so the first free one ends the list.
      for (let k = first + count; k < first + PER_PARTICLE && partner[k] !== 0; k++) partner[k] = 0;
      held[s] = count;
    }
    if (create && wanted) this.join(particles, neighbours, fluids, spacing, velocity);
  }

  private join(
    particles: Particles, neighbours: Neighbours, fluids: readonly FluidNumbers[], spacing: number,
    velocity: Float64Array,
  ): void {
    const { partner, rest, held } = this;
    const { x, delta, bits, slot, live } = particles;
    const { start, other, offset } = neighbours;
    const near = 1.5 * spacing;
    const close = 0.3 * spacing;
    for (let i = 0; i < live; i++) {
      const flags = bits[i]!;
      const fluid = fluids[flags & FLUID_MASK]!;
      if (!fluid.springs || flags & SPLATTER) continue;
      next: for (let p = start[i]!, end = start[i + 1]!; p < end; p++) {
        const r = offset[p * 4 + 3]!;
        if (r > near || r < close) continue;
        const j = other[p]!;
        const own = slot[i]! < slot[j]! ? i : j;
        const s = slot[own]!;
        const count = held[s]!;
        if (count >= PER_PARTICLE) continue;
        const theirs = bits[j]!;
        if (theirs & SPLATTER || apart(flags, theirs)) continue;
        const far = own === i ? j : i;
        const t = slot[far]!;
        const name = t | (bits[far]! & GENERATION_MASK) | USED;
        for (let k = s * PER_PARTICLE, last = k + count; k < last; k++) if (partner[k] === name) continue next;
        const a = s * 3;
        const b = t * 3;
        const ax = velocity[a]!, ay = velocity[a + 1]!, az = velocity[a + 2]!;
        const bx = velocity[b]!, by = velocity[b + 1]!, bz = velocity[b + 2]!;
        const flyingA = !(flags & LANDED) && ax * ax + ay * ay + az * az > IN_FLIGHT_SPEED ** 2;
        const flyingB = !(theirs & LANDED) && bx * bx + by * by + bz * bz > IN_FLIGHT_SPEED ** 2;
        if (flyingA && flyingB) continue;
        // Nor do two that rush past each other. A firm fluid that has landed joins faster, or what hits a lump glances
        // off it as beads.
        const joining = JOINING_SPEED + (flyingA || flyingB ? 0 : FIRM_JOINING * fluid.firm);
        if ((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2 > joining ** 2) continue;
        const made = r > spacing ? r : spacing;
        partner[s * PER_PARTICLE + count] = name;
        rest[s * PER_PARTICLE + count] = made;
        held[s] = count + 1;
        this.joined[s] = 1;
        this.joined[t] = 1;
        if (r < 1e-7) continue;
        const error = r - made;
        const stiff = error > 0 && fluid.stringStiffness > fluid.springStiffness
          ? fluid.stringStiffness : fluid.springStiffness;
        const half = (0.5 * stiff * error) / r;
        const u = own * 3, w = far * 3;
        const dx = x[w]! - x[u]!, dy = x[w + 1]! - x[u + 1]!, dz = x[w + 2]! - x[u + 2]!;
        delta[u] = delta[u]! + dx * half;
        delta[u + 1] = delta[u + 1]! + dy * half;
        delta[u + 2] = delta[u + 2]! + dz * half;
        delta[w] = delta[w]! - dx * half;
        delta[w + 1] = delta[w + 1]! - dy * half;
        delta[w + 2] = delta[w + 2]! - dz * half;
      }
    }
  }
}
