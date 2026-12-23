// What the renderer draws for each particle (src/sim/fluid/shaders/output.wgsl), and what the 'fluid.contact' readback
// reports. The particles are coarse here, so the shapes are chosen for a smooth picture: long along a falling rope,
// flat on a surface.

import type { Vec3 } from '../../contracts/simulation';
import type { FluidNumbers } from '../../sim/fluid/fluidParams';
import type { Jiggle } from './jiggle';
import { FLUID_MASK, ON_FABRIC, ON_OBJECT, SIDE_MASK, SIDE_SHIFT, SPLATTER, type Particles } from './particles';
import type { Neighbours } from './neighbours';

export interface FluidArrays {
  /** vec4 per live particle, as ParticleOutputs of the contract has them. */
  readonly particlePosition: Float32Array<ArrayBuffer>;
  readonly particleAxis: Float32Array<ArrayBuffer>;
  readonly particleVelocity: Float32Array<ArrayBuffer>;
  /** vec4 per live particle: fabric side, on fabric, on object, mass share. */
  readonly particleContact: Float32Array<ArrayBuffer>;
}

export function createFluidArrays(capacity: number): FluidArrays {
  const vectors = () => new Float32Array(capacity * 4);
  return { particlePosition: vectors(), particleAxis: vectors(), particleVelocity: vectors(), particleContact: vectors() };
}

/** Drawing radius over the particle spacing: neighbours at rest spacing overlap well. */
const DRAW_RADIUS = 0.8;
/**
 * The stream starts thin, as out of a spout: the first of an arc is often seen end on, where coarse particles stack
 * into a knob. The share of the radius at the nozzle, and the way over which it grows to the whole.
 */
const SPOUT_SHARE = 0.55;
const SPOUT_LENGTH = 0.22;

export class FluidOutput {
  /** Live particles of the arrays. */
  count = 0;
  readonly arrays: FluidArrays;
  private readonly matrix = new Float64Array(6);
  private readonly vector = new Float64Array(3);

  constructor(capacity: number, private readonly spacing: number) {
    this.arrays = createFluidArrays(capacity);
  }

  clear(): void {
    this.count = 0;
  }

  /**
   * After the last substep of a frame, before the flags of the contacts are gone from `particles.bits`. What wobbles
   * is drawn where `jiggle` puts it, not where the solver has it.
   */
  update(
    particles: Particles, neighbours: Neighbours, spread: Float64Array, nozzle: Vec3 | null, jiggle: Jiggle,
    fluids: readonly FluidNumbers[],
  ): void {
    const { x, bits, share, slot, velocity, live } = particles;
    const { particlePosition: position, particleAxis: axis, particleVelocity: out, particleContact: contact } = this.arrays;
    for (let i = 0; i < live; i++) {
      const flags = bits[i]!;
      const at = i * 4;
      const s = slot[i]! * 3;
      const near = neighbours.count[i]!;
      // A lone particle is a small drop, not a ball of the size of its share of a body of fluid.
      let radius = DRAW_RADIUS * this.spacing * (0.7 + 0.3 * Math.min(near / 8, 1));
      if (flags & SPLATTER) radius *= 0.6;
      if (nozzle && !(flags & (ON_FABRIC | ON_OBJECT))) {
        const a = x[i * 3]! - nozzle[0], b = x[i * 3 + 1]! - nozzle[1], c = x[i * 3 + 2]! - nozzle[2];
        const way = a * a + b * b + c * c;
        if (way < SPOUT_LENGTH * SPOUT_LENGTH) radius *= SPOUT_SHARE + (1 - SPOUT_SHARE) * Math.sqrt(way) / SPOUT_LENGTH;
      }
      const px = x[i * 3]!, py = x[i * 3 + 1]!, pz = x[i * 3 + 2]!;
      const fluid = fluids[flags & FLUID_MASK]!;
      if (!(fluid.firm > 0 && jiggle.draw(slot[i]!, fluid, px, py, pz, position, at))) {
        position[at] = px;
        position[at + 1] = py;
        position[at + 2] = pz;
      }
      position[at + 3] = radius;
      this.axisOf(spread, i, axis, at);
      out[at] = velocity[s]!;
      out[at + 1] = velocity[s + 1]!;
      out[at + 2] = velocity[s + 2]!;
      out[at + 3] = flags & FLUID_MASK;
      const side = (flags & SIDE_MASK) >> SIDE_SHIFT;
      contact[at] = side === 1 ? 1 : side === 2 ? -1 : 0;
      contact[at + 1] = flags & ON_FABRIC ? 1 : 0;
      contact[at + 2] = flags & ON_OBJECT ? 1 : 0;
      contact[at + 3] = share[i]!;
    }
    this.count = live;
  }

  write(out: FluidArrays): void {
    const n = this.count * 4;
    out.particlePosition.set(this.arrays.particlePosition.subarray(0, n));
    out.particleAxis.set(this.arrays.particleAxis.subarray(0, n));
    out.particleVelocity.set(this.arrays.particleVelocity.subarray(0, n));
    out.particleContact.set(this.arrays.particleContact.subarray(0, n));
  }

  /** The axis comes from the spread of the neighbours, a cheap form of Yu and Turk: long inside a rope, flat in a sheet. */
  private axisOf(spread: Float64Array, i: number, axis: Float32Array, at: number): void {
    const o = i * 10;
    const total = spread[o]!;
    axis[at] = 0;
    axis[at + 1] = 1;
    axis[at + 2] = 0;
    axis[at + 3] = 1;
    if (total < 0.5) return;
    const mx = spread[o + 1]! / total, my = spread[o + 2]! / total, mz = spread[o + 3]! / total;
    const xx = spread[o + 4]! / total - mx * mx, yy = spread[o + 5]! / total - my * my, zz = spread[o + 6]! / total - mz * mz;
    const xy = spread[o + 7]! / total - mx * my, yz = spread[o + 8]! / total - my * mz, zx = spread[o + 9]! / total - mz * mx;
    const trace = xx + yy + zz;
    if (trace < 1e-6) return;
    const { matrix: m, vector: e } = this;
    m[0] = xx;
    m[1] = yy;
    m[2] = zz;
    m[3] = xy;
    m[4] = yz;
    m[5] = zx;
    const largest = this.principal(0.31, 0.93, 0.19);
    // A rod has clearly more of its spread on one axis than the third of an even cloud.
    if (largest > 0.42 * trace) {
      const others = (trace - largest) * 0.5;
      axis[at] = e[0]!;
      axis[at + 1] = e[1]!;
      axis[at + 2] = e[2]!;
      axis[at + 3] = Math.min(1.6, Math.max(1, Math.sqrt(largest / Math.max(others, 1e-6))));
      return;
    }
    // A disc has almost none on one axis: the longest of trace * identity - c is the shortest of c.
    const a = e[0]!, b = e[1]!, c = e[2]!;
    m[0] = trace - xx;
    m[1] = trace - yy;
    m[2] = trace - zz;
    m[3] = -xy;
    m[4] = -yz;
    m[5] = -zx;
    // Across the long axis.
    const turned = this.principal(b * 0.69 - c * 0.11, c * 0.71 - a * 0.69, a * 0.11 - b * 0.71);
    const smallest = trace - turned;
    if (smallest < 0.12 * trace) {
      axis[at] = e[0]!;
      axis[at + 1] = e[1]!;
      axis[at + 2] = e[2]!;
      axis[at + 3] = Math.min(1, Math.max(0.45, Math.sqrt(Math.max(smallest, 0) / (0.5 * (trace - smallest))) * 1.6));
    }
  }

  /** The longest eigenvector of `matrix` by power iteration into `vector`, and its eigenvalue. */
  private principal(x: number, y: number, z: number): number {
    const { matrix: m, vector: e } = this;
    let long = Math.sqrt(x * x + y * y + z * z) || 1;
    x /= long;
    y /= long;
    z /= long;
    for (let k = 0; k < 6; k++) {
      const a = m[0]! * x + m[3]! * y + m[5]! * z;
      const b = m[3]! * x + m[1]! * y + m[4]! * z;
      const c = m[5]! * x + m[4]! * y + m[2]! * z;
      long = Math.sqrt(a * a + b * b + c * c);
      if (long < 1e-12) break;
      x = a / long;
      y = b / long;
      z = c / long;
    }
    e[0] = x;
    e[1] = y;
    e[2] = z;
    return x * (m[0]! * x + m[3]! * y + m[5]! * z) + y * (m[3]! * x + m[1]! * y + m[4]! * z)
      + z * (m[5]! * x + m[4]! * y + m[2]! * z);
  }
}
