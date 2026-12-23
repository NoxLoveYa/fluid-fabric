// XSPH viscosity and Akinci cohesion on the new velocities, then back to the slots, as
// src/sim/fluid/shaders/finalize.wgsl has it. On the last substep of a frame it also gathers the spread of the
// neighbours of each particle, from which output.ts takes the axes.

import { FLUID_IDS } from '../../contracts/settings';
import type { FluidNumbers } from '../../sim/fluid/fluidParams';
import type { Neighbours } from './neighbours';
import {
  FLUID_MASK, KERNEL, NEAR_FABRIC, ON_FABRIC, ON_OBJECT, type Particles, SPLATTER,
} from './particles';

const FLUIDS = FLUID_IDS.length;

export class Finalize {
  /** Per particle: the sum of weights, then of the offsets (three), their squares (three) and crossed (three). */
  readonly spread: Float64Array;
  private readonly density: Float64Array;
  private readonly blend: Float64Array;
  private readonly pull: Float64Array;
  private readonly viscosity = new Float64Array(FLUIDS * FLUIDS);
  private readonly tension = new Float64Array(FLUIDS * FLUIDS);

  constructor(capacity: number) {
    this.spread = new Float64Array(capacity * 10);
    this.density = new Float64Array(capacity);
    this.blend = new Float64Array(capacity * 3);
    this.pull = new Float64Array(capacity * 3);
  }

  /** The numbers of each pair of fluids. Once per frame. */
  plan(fluids: readonly FluidNumbers[]): void {
    for (let a = 0; a < FLUIDS; a++) {
      for (let b = 0; b < FLUIDS; b++) {
        const own = fluids[a]!;
        const other = fluids[b]!;
        // Both sides of a pair take the same numbers, so the exchange keeps its momentum. The harmonic mean is close to
        // the thinner fluid, which therefore runs off the thicker one instead of sticking to it.
        this.viscosity[a * FLUIDS + b] = a === b ? own.xsph
          : (2 * own.xsph * other.xsph) / Math.max(own.xsph + other.xsph, 1e-9);
        this.tension[a * FLUIDS + b] = a === b ? own.cohesion : 0.5 * Math.min(own.cohesion, other.cohesion);
      }
    }
  }

  run(
    particles: Particles, neighbours: Neighbours, fluids: readonly FluidNumbers[], spacing: number, dt: number,
    added: number, gather: boolean,
  ): void {
    const { spread, density, blend, pull, viscosity, tension } = this;
    const { x, v, bits, share, slot, position, mass, velocity, flags, live } = particles;
    const { start, other } = neighbours;
    const h = KERNEL * spacing;
    const h2 = h * h;
    const perH = 1 / h;
    density.fill(1, 0, live);
    blend.fill(0, 0, live * 3);
    pull.fill(0, 0, live * 3);
    if (gather) spread.fill(0, 0, live * 10);

    for (let i = 0; i < live; i++) {
      const row = (bits[i]! & FLUID_MASK) * FLUIDS;
      const i3 = i * 3;
      const vx = v[i3]!, vy = v[i3 + 1]!, vz = v[i3 + 2]!;
      const px = x[i3]!, py = x[i3 + 1]!, pz = x[i3 + 2]!;
      let rho = 0, bx = 0, by = 0, bz = 0, qx = 0, qy = 0, qz = 0;
      let near0 = 0, mx0 = 0, my0 = 0, mz0 = 0, sx0 = 0, sy0 = 0, sz0 = 0, xy0 = 0, yz0 = 0, zx0 = 0;
      for (let p = start[i]!, end = start[i + 1]!; p < end; p++) {
        const j = other[p]!;
        // The corrections have moved the particles since the search; the distances of it would not do for jelly.
        const dx = px - x[j * 3]!, dy = py - x[j * 3 + 1]!, dz = pz - x[j * 3 + 2]!;
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 >= h2 || r2 < 1e-14) continue;
        const r = Math.sqrt(r2);
        const q = r * perH;
        const a = 1 - q * q;
        const w = a * a * a;
        const s = (1 - q) * q;
        let cohesion = 64 * s * s * s;
        if (q <= 0.5) cohesion = 2 * cohesion - 1;
        const pair = row + (bits[j]! & FLUID_MASK);
        const mix = w * viscosity[pair]!;
        const draw = (cohesion * tension[pair]!) / r;
        rho += w;
        density[j] = density[j]! + w;
        const j3 = j * 3;
        const ex = (v[j3]! - vx) * mix, ey = (v[j3 + 1]! - vy) * mix, ez = (v[j3 + 2]! - vz) * mix;
        bx += ex;
        by += ey;
        bz += ez;
        blend[j3] = blend[j3]! - ex;
        blend[j3 + 1] = blend[j3 + 1]! - ey;
        blend[j3 + 2] = blend[j3 + 2]! - ez;
        const cx = dx * draw, cy = dy * draw, cz = dz * draw;
        qx -= cx;
        qy -= cy;
        qz -= cz;
        pull[j3] = pull[j3]! + cx;
        pull[j3 + 1] = pull[j3 + 1]! + cy;
        pull[j3 + 2] = pull[j3 + 2]! + cz;
        if (!gather) continue;
        // From i to j; the other way round only the mean changes its sign.
        const ox = -dx * perH, oy = -dy * perH, oz = -dz * perH;
        const mx = ox * a, my = oy * a, mz = oz * a;
        const sx = ox * mx, sy = oy * my, sz = oz * mz;
        const xy = ox * my, yz = oy * mz, zx = oz * mx;
        near0 += a;
        mx0 += mx;
        my0 += my;
        mz0 += mz;
        sx0 += sx;
        sy0 += sy;
        sz0 += sz;
        xy0 += xy;
        yz0 += yz;
        zx0 += zx;
        const b0 = j * 10;
        spread[b0] = spread[b0]! + a;
        spread[b0 + 1] = spread[b0 + 1]! - mx;
        spread[b0 + 2] = spread[b0 + 2]! - my;
        spread[b0 + 3] = spread[b0 + 3]! - mz;
        spread[b0 + 4] = spread[b0 + 4]! + sx;
        spread[b0 + 5] = spread[b0 + 5]! + sy;
        spread[b0 + 6] = spread[b0 + 6]! + sz;
        spread[b0 + 7] = spread[b0 + 7]! + xy;
        spread[b0 + 8] = spread[b0 + 8]! + yz;
        spread[b0 + 9] = spread[b0 + 9]! + zx;
      }
      density[i] = density[i]! + rho;
      blend[i3] = blend[i3]! + bx;
      blend[i3 + 1] = blend[i3 + 1]! + by;
      blend[i3 + 2] = blend[i3 + 2]! + bz;
      pull[i3] = pull[i3]! + qx;
      pull[i3 + 1] = pull[i3 + 1]! + qy;
      pull[i3 + 2] = pull[i3 + 2]! + qz;
      if (!gather) continue;
      const a0 = i * 10;
      spread[a0] = spread[a0]! + near0;
      spread[a0 + 1] = spread[a0 + 1]! + mx0;
      spread[a0 + 2] = spread[a0 + 2]! + my0;
      spread[a0 + 3] = spread[a0 + 3]! + mz0;
      spread[a0 + 4] = spread[a0 + 4]! + sx0;
      spread[a0 + 5] = spread[a0 + 5]! + sy0;
      spread[a0 + 6] = spread[a0 + 6]! + sz0;
      spread[a0 + 7] = spread[a0 + 7]! + xy0;
      spread[a0 + 8] = spread[a0 + 8]! + yz0;
      spread[a0 + 9] = spread[a0 + 9]! + zx0;
    }

    for (let i = 0; i < live; i++) {
      const s = slot[i]!;
      const f = bits[i]!;
      const fluid = fluids[f & FLUID_MASK]!;
      let vx = v[i * 3]!, vy = v[i * 3 + 1]!, vz = v[i * 3 + 2]!;
      // At a surface the contact and density corrections may turn and stop a particle freely, but add only so much
      // speed, so that a drag does not fling it. The slot still holds the velocity before them.
      if (f & (NEAR_FABRIC | ON_OBJECT) && !(f & SPLATTER)) {
        const ux = velocity[s * 3]!, uy = velocity[s * 3 + 1]!, uz = velocity[s * 3 + 2]!;
        const before = Math.sqrt(ux * ux + uy * uy + uz * uz);
        const limit = Math.max(before + added, fluid.adhesion * dt);
        const long = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (long > limit) {
          vx *= limit / long;
          vy *= limit / long;
          vz *= limit / long;
        }
      }
      const px = pull[i * 3]!, py = pull[i * 3 + 1]!, pz = pull[i * 3 + 2]!;
      const drawn = Math.sqrt(px * px + py * py + pz * pz);
      const most = 2 * fluid.cohesion;
      const gain = (drawn > most ? most / drawn : 1) * dt;
      velocity[s * 3] = vx + blend[i * 3]! / density[i]! + px * gain;
      velocity[s * 3 + 1] = vy + blend[i * 3 + 1]! / density[i]! + py * gain;
      velocity[s * 3 + 2] = vz + blend[i * 3 + 2]! / density[i]! + pz * gain;
      position[s * 3] = x[i * 3]!;
      position[s * 3 + 1] = x[i * 3 + 1]!;
      position[s * 3 + 2] = x[i * 3 + 2]!;
      mass[s] = share[i]!;
      // The flags of the contacts are those of this substep only; the next one starts without them.
      flags[s] = f & ~(ON_OBJECT | ON_FABRIC | NEAR_FABRIC);
    }
  }
}
