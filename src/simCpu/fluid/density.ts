// The density constraint of PBF, as src/sim/fluid/shaders/density.wgsl has it, with each pair visited once.

import type { FluidNumbers } from '../../sim/fluid/fluidParams';
import type { Neighbours } from './neighbours';
import { FLUID_MASK, KERNEL, type Particles } from './particles';

// Spiky gradient over the poly6 weight that is 1 at distance 0: 45 * 64 / 315.
const GRADIENT = 9.142857;
// Particles closer than this share of the spacing push apart, or cohesion squeezes a falling stream to a hair.
const CLOSEST = 0.85;
const FIRM_HARDER = 1.5;

export class Density {
  private readonly density: Float64Array;
  private readonly own: Float64Array;
  private readonly others: Float64Array;
  private readonly lambda: Float64Array;
  private readonly sum: Float64Array;
  private readonly part: Float64Array;
  private readonly close: Int32Array;
  /** By pair: the share of its offset that is the gradient, from the first pass for the second. */
  private readonly slope: Float32Array;

  constructor(capacity: number, pairs: number) {
    this.density = new Float64Array(capacity);
    this.own = new Float64Array(capacity * 3);
    this.others = new Float64Array(capacity);
    this.lambda = new Float64Array(capacity);
    this.sum = new Float64Array(capacity * 3);
    this.part = new Float64Array(capacity * 3);
    this.close = new Int32Array(capacity);
    this.slope = new Float32Array(pairs);
  }

  /** Writes the correction of this iteration into `particles.delta`. */
  solve(
    particles: Particles, neighbours: Neighbours, spacing: number, rest: number, relaxation: number,
    fluids: readonly FluidNumbers[],
  ): void {
    const { density, own, others, lambda, sum, part, close, slope } = this;
    const { bits, delta, live } = particles;
    const { start, other, offset } = neighbours;
    const h = KERNEL * spacing;
    const scale = GRADIENT / h;
    const perH = 1 / h;
    const closest = CLOSEST * spacing;

    density.fill(1, 0, live);
    own.fill(0, 0, live * 3);
    others.fill(0, 0, live);
    for (let i = 0; i < live; i++) {
      let rho = 0, ox = 0, oy = 0, oz = 0, squared = 0;
      for (let k = start[i]!, end = start[i + 1]!; k < end; k++) {
        const j = other[k]!;
        const at = k * 4;
        const r = offset[at + 3]!;
        const q = r * perH;
        const a = 1 - q * q;
        const w = a * a * a;
        rho += w;
        density[j] = density[j]! + w;
        const g = r > 1e-7 ? (scale * (1 - q) * (1 - q)) / r : 0;
        slope[k] = g;
        const gx = offset[at]! * g, gy = offset[at + 1]! * g, gz = offset[at + 2]! * g;
        const g2 = gx * gx + gy * gy + gz * gz;
        ox += gx;
        oy += gy;
        oz += gz;
        squared += g2;
        own[j * 3] = own[j * 3]! - gx;
        own[j * 3 + 1] = own[j * 3 + 1]! - gy;
        own[j * 3 + 2] = own[j * 3 + 2]! - gz;
        others[j] = others[j]! + g2;
      }
      density[i] = density[i]! + rho;
      own[i * 3] = own[i * 3]! + ox;
      own[i * 3 + 1] = own[i * 3 + 1]! + oy;
      own[i * 3 + 2] = own[i * 3 + 2]! + oz;
      others[i] = others[i]! + squared;
    }
    // Only compression is corrected; cohesion holds the fluid together.
    for (let i = 0; i < live; i++) {
      const c = density[i]! / rest - 1;
      const gx = own[i * 3]!, gy = own[i * 3 + 1]!, gz = own[i * 3 + 2]!;
      // The springs of a firm fluid squeeze it, and its one iteration has to push back harder than it would by itself.
      const harder = 1 + FIRM_HARDER * fluids[bits[i]! & FLUID_MASK]!.firm;
      lambda[i] = c > 0 ? (-c * harder) / ((gx * gx + gy * gy + gz * gz + others[i]!) / (rest * rest) + relaxation) : 0;
    }

    sum.fill(0, 0, live * 3);
    part.fill(0, 0, live * 3);
    close.fill(0, 0, live);
    for (let i = 0; i < live; i++) {
      const li = lambda[i]!;
      let sx = 0, sy = 0, sz = 0;
      for (let k = start[i]!, end = start[i + 1]!; k < end; k++) {
        const j = other[k]!;
        const at = k * 4;
        const l = li + lambda[j]!;
        if (l !== 0) {
          const g = slope[k]! * l;
          const gx = offset[at]! * g, gy = offset[at + 1]! * g, gz = offset[at + 2]! * g;
          sx -= gx;
          sy -= gy;
          sz -= gz;
          sum[j * 3] = sum[j * 3]! + gx;
          sum[j * 3 + 1] = sum[j * 3 + 1]! + gy;
          sum[j * 3 + 2] = sum[j * 3 + 2]! + gz;
        }
        const r = offset[at + 3]!;
        if (r >= closest) continue;
        // Particles in one place part vertically.
        const half = 0.5 * (closest - r);
        let ax = 0, ay = -half, az = 0;
        if (r > 1e-7) {
          const g = half / r;
          ax = offset[at]! * g;
          ay = offset[at + 1]! * g;
          az = offset[at + 2]! * g;
        }
        part[i * 3] = part[i * 3]! + ax;
        part[i * 3 + 1] = part[i * 3 + 1]! + ay;
        part[i * 3 + 2] = part[i * 3 + 2]! + az;
        part[j * 3] = part[j * 3]! - ax;
        part[j * 3 + 1] = part[j * 3 + 1]! - ay;
        part[j * 3 + 2] = part[j * 3 + 2]! - az;
        close[i] = close[i]! + 1;
        close[j] = close[j]! + 1;
      }
      sum[i * 3] = sum[i * 3]! + sx;
      sum[i * 3 + 1] = sum[i * 3 + 1]! + sy;
      sum[i * 3 + 2] = sum[i * 3 + 2]! + sz;
    }
    const most = 0.5 * spacing;
    for (let i = 0; i < live; i++) {
      const n = close[i]! || 1;
      let cx = sum[i * 3]! / rest + part[i * 3]! / n;
      let cy = sum[i * 3 + 1]! / rest + part[i * 3 + 1]! / n;
      let cz = sum[i * 3 + 2]! / rest + part[i * 3 + 2]! / n;
      const long = Math.sqrt(cx * cx + cy * cy + cz * cz);
      if (long > most) {
        cx *= most / long;
        cy *= most / long;
        cz *= most / long;
      }
      delta[i * 3] = cx;
      delta[i * 3 + 1] = cy;
      delta[i * 3 + 2] = cz;
    }
  }
}
