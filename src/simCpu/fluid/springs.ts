// Breakable springs with plastic flow, as src/sim/fluid/shaders/springs.wgsl has them. A particle owns up to eight,
// kept by slot, so they outlive the sorting. The particle in the lower slot owns the spring of a pair. Each substep
// lists the springs by the cell order of their ends, and the iterations run over that list.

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
  /** The springs of the substep: their two ends in cell order and their rest length. */
  private readonly from: Int32Array;
  private readonly to: Int32Array;
  private readonly length: Float64Array;
  private links = 0;

  constructor(capacity: number) {
    const size = capacity * PER_PARTICLE;
    this.partner = new Int32Array(size);
    this.rest = new Float64Array(size);
    this.held = new Uint8Array(capacity);
    this.from = new Int32Array(size);
    this.to = new Int32Array(size);
    this.length = new Float64Array(size);
  }

  drop(slot: number): void {
    this.partner.fill(0, slot * PER_PARTICLE, (slot + 1) * PER_PARTICLE);
  }

  clear(): void {
    this.partner.fill(0);
    this.links = 0;
  }

  /**
   * Once per substep: drop dead and overstretched springs, let rest lengths flow, and, when `create`, fill the free
   * places.
   */
  update(
    particles: Particles, neighbours: Neighbours, fluids: readonly FluidNumbers[], spacing: number, create: boolean,
  ): void {
    const { partner, rest, held, from, to, length } = this;
    const { x, bits, slot, velocity, sorted, live } = particles;
    const longest = 2.2 * spacing;
    let links = 0;
    let wanted = false;
    for (let i = 0; i < live; i++) {
      const s = slot[i]!;
      const flags = bits[i]!;
      const fluid = fluids[flags & FLUID_MASK]!;
      const first = s * PER_PARTICLE;
      let count = 0;
      if (fluid.springs && !(flags & SPLATTER)) {
        wanted = true;
        for (let k = first; k < first + PER_PARTICLE; k++) {
          const name = partner[k]!;
          if (name === 0) break;
          const j = sorted[name & 0xffff]!;
          // The partner has died, or its slot was taken again.
          if (j < 0 || (bits[j]! & GENERATION_MASK) !== (name & GENERATION_MASK) || apart(flags, bits[j]!)) continue;
          const dx = x[i * 3]! - x[j * 3]!, dy = x[i * 3 + 1]! - x[j * 3 + 1]!, dz = x[i * 3 + 2]! - x[j * 3 + 2]!;
          const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const old = rest[k]!;
          if (r > fluid.springBreak * old) continue;
          // Never shorter than the spacing, or springs made in an impact hold the lump compressed.
          const flowed = old + (r - old) * fluid.springFlow;
          const next = flowed > longest ? longest : flowed < spacing ? spacing : flowed;
          partner[first + count] = name;
          rest[first + count] = next;
          from[links] = i;
          to[links] = j;
          length[links++] = next;
          count++;
        }
      }
      for (let k = first + count; k < first + PER_PARTICLE; k++) partner[k] = 0;
      held[s] = count;
    }

    if (create && wanted) {
      const { start, other } = neighbours;
      const near = (1.5 * spacing) ** 2;
      const close = (0.3 * spacing) ** 2;
      for (let i = 0; i < live; i++) {
        const flags = bits[i]!;
        if (!fluids[flags & FLUID_MASK]!.springs || flags & SPLATTER) continue;
        next: for (let p = start[i]!, end = start[i + 1]!; p < end; p++) {
          const j = other[p]!;
          const own = slot[i]! < slot[j]! ? i : j;
          const s = slot[own]!;
          const count = held[s]!;
          if (count >= PER_PARTICLE) continue;
          const dx = x[i * 3]! - x[j * 3]!, dy = x[i * 3 + 1]! - x[j * 3 + 1]!, dz = x[i * 3 + 2]! - x[j * 3 + 2]!;
          const r2 = dx * dx + dy * dy + dz * dz;
          if (r2 > near || r2 < close) continue;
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
          if (!(flags & LANDED) && !(theirs & LANDED)
            && ax * ax + ay * ay + az * az > IN_FLIGHT_SPEED ** 2 && bx * bx + by * by + bz * bz > IN_FLIGHT_SPEED ** 2) {
            continue;
          }
          // Nor do two that rush past each other.
          if ((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2 > JOINING_SPEED ** 2) continue;
          const r = Math.sqrt(r2);
          const made = r > spacing ? r : spacing;
          partner[s * PER_PARTICLE + count] = name;
          rest[s * PER_PARTICLE + count] = made;
          held[s] = count + 1;
          from[links] = own;
          to[links] = far;
          length[links++] = made;
        }
      }
    }
    this.links = links;
  }

  /** Each spring moves both ends half of its correction, added to `particles.delta`. */
  solve(particles: Particles, fluids: readonly FluidNumbers[]): void {
    const { from, to, length, links } = this;
    const { x, bits, delta } = particles;
    for (let k = 0; k < links; k++) {
      const i = from[k]!;
      const j = to[k]!;
      const dx = x[j * 3]! - x[i * 3]!, dy = x[j * 3 + 1]! - x[i * 3 + 1]!, dz = x[j * 3 + 2]! - x[i * 3 + 2]!;
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (r < 1e-7) continue;
      const fluid = fluids[bits[i]! & FLUID_MASK]!;
      // Elasticity pushes and pulls; stringiness only pulls, so it makes strings without bounce.
      const error = r - length[k]!;
      const stiffness = error > 0 && fluid.stringStiffness > fluid.springStiffness
        ? fluid.stringStiffness : fluid.springStiffness;
      const half = (0.5 * stiffness * error) / r;
      delta[i * 3] = delta[i * 3]! + dx * half;
      delta[i * 3 + 1] = delta[i * 3 + 1]! + dy * half;
      delta[i * 3 + 2] = delta[i * 3 + 2]! + dz * half;
      delta[j * 3] = delta[j * 3]! - dx * half;
      delta[j * 3 + 1] = delta[j * 3 + 1]! - dy * half;
      delta[j * 3 + 2] = delta[j * 3 + 2]! - dz * half;
    }
  }
}
