// Contact with the object through its distance field (src/sim/fluid/shaders/contact.wgsl): the position correction of
// an iteration, and afterwards the velocity from the movement with friction and adhesion.

import { HALF_EXTENT, voxelSize, type DistanceField } from '../../geometry/distanceField';
import type { FluidNumbers } from '../../sim/fluid/fluidParams';
import {
  ADHERES, FLUID_MASK, ON_OBJECT, type Particles, random, REACHED_OBJECT, SPLATTER,
} from '../fluid/particles';

/** A particle that a fast impact throws off keeps this share of its mass. */
const SPECK_MASS = 0.2;
const SPLASH_SPEED = 1.6;

export class ObjectContact {
  /** The gradient of the distance, then the distance, at the last sampled place. */
  private readonly sample = new Float64Array(4);
  /** The distance at the voxel centres alone, to pass over particles that are far from the object. */
  private readonly coarse: Float32Array;

  constructor(
    private readonly field: DistanceField, private readonly spacing: number, private readonly radius: number,
    /** Reach of the adhesion beyond the contact radius. */
    private readonly reach: number,
  ) {
    this.coarse = new Float32Array(field.resolution ** 3);
    for (let i = 0; i < this.coarse.length; i++) this.coarse[i] = field.data[i * 4 + 3]!;
  }

  /** The density and spring corrections, then out of the object. */
  apply(particles: Particles): void {
    const { x, delta, bits, live } = particles;
    const { spacing, radius, sample } = this;
    const most = 0.5 * spacing;
    const touching = radius + 0.25 * spacing;
    for (let i = 0; i < live; i++) {
      let dx = delta[i * 3]!, dy = delta[i * 3 + 1]!, dz = delta[i * 3 + 2]!;
      const long = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (long > most) {
        dx *= most / long;
        dy *= most / long;
        dz *= most / long;
      }
      let px = x[i * 3]! + dx, py = x[i * 3 + 1]! + dy, pz = x[i * 3 + 2]! + dz;
      if (this.near(px, py, pz, touching)) {
        this.read(px, py, pz);
        const distance = sample[3]!;
        if (distance < touching) {
          bits[i] = bits[i]! | ON_OBJECT;
          if (distance < radius) {
            const out = (radius - distance) / Math.max(Math.sqrt(sample[0]! ** 2 + sample[1]! ** 2 + sample[2]! ** 2), 1e-6);
            px += sample[0]! * out;
            py += sample[1]! * out;
            pz += sample[2]! * out;
          }
        }
      }
      x[i * 3] = px;
      x[i * 3 + 1] = py;
      x[i * 3 + 2] = pz;
    }
  }

  /** Velocity from the movement, with friction and adhesion on the object. The fabric has its turn after it. */
  velocity(particles: Particles, fluids: readonly FluidNumbers[], dt: number, fastest: number, seed: number): void {
    const { x, start, v, bits, share, slot, velocity, live } = particles;
    const { radius, spacing, reach, sample } = this;
    const rate = 1 / dt;
    for (let i = 0; i < live; i++) {
      const i3 = i * 3;
      let vx = (x[i3]! - start[i3]!) * rate, vy = (x[i3 + 1]! - start[i3 + 1]!) * rate, vz = (x[i3 + 2]! - start[i3 + 2]!) * rate;
      const long = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (long > fastest) {
        vx *= fastest / long;
        vy *= fastest / long;
        vz *= fastest / long;
      }
      let flags = bits[i]! & ~ADHERES;
      if (this.near(x[i3]!, x[i3 + 1]!, x[i3 + 2]!, radius + reach)) {
        this.read(x[i3]!, x[i3 + 1]!, x[i3 + 2]!);
        const distance = sample[3]!;
        const size = Math.max(Math.sqrt(sample[0]! ** 2 + sample[1]! ** 2 + sample[2]! ** 2), 1e-6);
        const nx = sample[0]! / size, ny = sample[1]! / size, nz = sample[2]! / size;
        const fluid = fluids[flags & FLUID_MASK]!;
        if (distance < radius + reach) {
          flags |= ADHERES;
          if (flags & ON_OBJECT) {
            const out = vx * nx + vy * ny + vz * nz;
            vx -= (vx - nx * out) * fluid.friction;
            vy -= (vy - ny * out) * fluid.friction;
            vz -= (vz - nz * out) * fluid.friction;
          }
          const draw = fluid.adhesion * dt;
          vx -= nx * draw;
          vy -= ny * draw;
          vz -= nz * draw;
        }
        // Judged where the particle ended up: the fabric may have pushed it away from the object again.
        if (flags & ON_OBJECT && distance < radius + 0.25 * spacing) flags |= REACHED_OBJECT;
        // A fast hit throws a few specks back off the surface.
        const s = slot[i]!;
        const into = -(velocity[s * 3]! * nx + velocity[s * 3 + 1]! * ny + velocity[s * 3 + 2]! * nz);
        if ((flags & (ON_OBJECT | SPLATTER)) === ON_OBJECT && into > SPLASH_SPEED && random(s ^ seed) < fluid.splash) {
          // A direction along the surface.
          const ax = random(s + seed) - 0.5, ay = random(s + seed + 1) - 0.5, az = random(s + seed + 2) - 0.5;
          const cx = ny * az - nz * ay, cy = nz * ax - nx * az, cz = nx * ay - ny * ax;
          const up = (0.25 + 0.25 * random((s ^ seed) + 1)) * into;
          const along = ((0.3 + 0.5 * random((s ^ seed) + 2)) * into) / Math.max(Math.hypot(cx, cy, cz), 1e-6);
          vx = nx * up + cx * along;
          vy = ny * up + cy * along;
          vz = nz * up + cz * along;
          flags |= SPLATTER;
          share[i] = share[i]! * SPECK_MASS;
        }
      }
      bits[i] = flags;
      v[i3] = vx;
      v[i3 + 1] = vy;
      v[i3 + 2] = vz;
    }
  }

  /** False where the object is certainly farther than `within`. */
  private near(x: number, y: number, z: number, within: number): boolean {
    const { resolution } = this.field;
    const h = voxelSize(resolution);
    const last = resolution - 1;
    const ix = Math.min(last, Math.max(0, Math.floor((x + HALF_EXTENT) / h)));
    const iy = Math.min(last, Math.max(0, Math.floor((y + HALF_EXTENT) / h)));
    const iz = Math.min(last, Math.max(0, Math.floor((z + HALF_EXTENT) / h)));
    // Half the diagonal of a voxel.
    return this.coarse[(iz * resolution + iy) * resolution + ix]! - 0.87 * h < within;
  }

  private read(x: number, y: number, z: number): void {
    const { resolution, data } = this.field;
    const h = voxelSize(resolution);
    const last = resolution - 1;
    const gx = Math.min(last, Math.max(0, (x + HALF_EXTENT) / h - 0.5));
    const gy = Math.min(last, Math.max(0, (y + HALF_EXTENT) / h - 0.5));
    const gz = Math.min(last, Math.max(0, (z + HALF_EXTENT) / h - 0.5));
    const ix = Math.min(last - 1, gx | 0);
    const iy = Math.min(last - 1, gy | 0);
    const iz = Math.min(last - 1, gz | 0);
    const fx = gx - ix, fy = gy - iy, fz = gz - iz;
    const row = resolution * 4;
    const slice = row * resolution;
    const at = ((iz * resolution + iy) * resolution + ix) * 4;
    for (let c = 0; c < 4; c++) {
      const o = at + c;
      const a = data[o]! + (data[o + 4]! - data[o]!) * fx;
      const b = data[o + row]! + (data[o + row + 4]! - data[o + row]!) * fx;
      const d = data[o + slice]! + (data[o + slice + 4]! - data[o + slice]!) * fx;
      const e = data[o + slice + row]! + (data[o + slice + row + 4]! - data[o + slice + row]!) * fx;
      const low = a + (b - a) * fy;
      this.sample[c] = low + (d + (e - d) * fy - low) * fz;
    }
  }
}
