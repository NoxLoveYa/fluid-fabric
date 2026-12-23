// Contact with the object through its distance field (src/sim/fluid/shaders/contact.wgsl): the position correction of
// an iteration, and afterwards the velocity from the movement with friction and adhesion.

import { HALF_EXTENT, voxelSize, type DistanceField } from '../../geometry/distanceField';
import type { FluidNumbers } from '../../sim/fluid/fluidParams';
import {
  ADHERES, FLUID_MASK, ON_OBJECT, type Particles, random, REACHED_OBJECT, SPLATTER, TOUCHED_FABRIC,
} from '../fluid/particles';

/** A particle that a fast impact throws off keeps this share of its mass. */
const SPECK_MASS = 0.2;
const SPLASH_SPEED = 1.6;
/**
 * No harder pull towards a surface, the net or the object, than full stickiness gives. The GPU pulls a firm fluid harder
 * still, but here, with one density iteration, that pull squeezes a lump far past its rest density.
 */
export const PULL_MOST = 60;

/**
 * The gradient of the distance and the distance at a place, into `out`: sampleField of src/geometry/distanceField.ts
 * for all four channels at once.
 */
export function readField({ resolution, data }: DistanceField, x: number, y: number, z: number, out: Float64Array): void {
  const scale = resolution / (2 * HALF_EXTENT);
  const last = resolution - 1;
  let gx = (x + HALF_EXTENT) * scale - 0.5, gy = (y + HALF_EXTENT) * scale - 0.5, gz = (z + HALF_EXTENT) * scale - 0.5;
  gx = gx > last ? last : gx > 0 ? gx : 0;
  gy = gy > last ? last : gy > 0 ? gy : 0;
  gz = gz > last ? last : gz > 0 ? gz : 0;
  let ix = gx | 0, iy = gy | 0, iz = gz | 0;
  if (ix === last) ix--;
  if (iy === last) iy--;
  if (iz === last) iz--;
  const fx = gx - ix, fy = gy - iy, fz = gz - iz;
  const row = resolution * 4;
  const slice = row * resolution;
  const at = ((iz * resolution + iy) * resolution + ix) * 4;
  const b = at + row, c = at + slice, d = c + row;
  for (let k = 0; k < 4; k++) {
    const e = data[at + k]!, f = data[b + k]!, g = data[c + k]!, h = data[d + k]!;
    const near = e + (data[at + 4 + k]! - e) * fx;
    const up = f + (data[b + 4 + k]! - f) * fx;
    const back = g + (data[c + 4 + k]! - g) * fx;
    const far = h + (data[d + 4 + k]! - h) * fx;
    const low = near + (up - near) * fy;
    out[k] = low + (back + (far - back) * fy - low) * fz;
  }
}

export class ObjectContact {
  /** The gradient of the distance, then the distance, at the last sampled place. */
  private readonly sample = new Float64Array(4);
  /** The distance at the voxel centres alone, to pass over particles that are far from the object. */
  private readonly coarse: Float32Array;
  /** Voxels per unit, and half the diagonal of a voxel. */
  private readonly scale: number;
  private readonly slack: number;

  constructor(
    private readonly field: DistanceField, private readonly spacing: number, private readonly radius: number,
    /** Reach of the adhesion beyond the contact radius. */
    private readonly reach: number,
  ) {
    this.coarse = new Float32Array(field.resolution ** 3);
    for (let i = 0; i < this.coarse.length; i++) this.coarse[i] = field.data[i * 4 + 3]!;
    this.scale = 1 / voxelSize(field.resolution);
    this.slack = 0.87 * voxelSize(field.resolution);
  }

  /** The density and spring corrections, then out of the object. */
  apply(particles: Particles, fluids: readonly FluidNumbers[]): void {
    const { x, start, delta, bits, live } = particles;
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
        readField(this.field, px, py, pz, sample);
        const distance = sample[3]!;
        if (distance < touching) {
          bits[i] = bits[i]! | ON_OBJECT;
          const size = Math.max(Math.sqrt(sample[0]! ** 2 + sample[1]! ** 2 + sample[2]! ** 2), 1e-6);
          if (distance < radius) {
            const out = (radius - distance) / size;
            px += sample[0]! * out;
            py += sample[1]! * out;
            pz += sample[2]! * out;
          }
          // Static friction of an elastic fluid: velocity friction alone lets its springs drag it along.
          const { hold } = fluids[bits[i]! & FLUID_MASK]!;
          if (hold > 0 && !(bits[i]! & SPLATTER)) {
            const nx = sample[0]! / size, ny = sample[1]! / size, nz = sample[2]! / size;
            const sx = px - start[i * 3]!, sy = py - start[i * 3 + 1]!, sz = pz - start[i * 3 + 2]!;
            const out = sx * nx + sy * ny + sz * nz;
            px -= (sx - nx * out) * hold;
            py -= (sy - ny * out) * hold;
            pz -= (sz - nz * out) * hold;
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
        readField(this.field, x[i3]!, x[i3 + 1]!, x[i3 + 2]!, sample);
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
          // What has touched the net on the object is held to it, or the foot of a lump slides off a steep side.
          const draw = Math.min(PULL_MOST, fluid.adhesion + (flags & TOUCHED_FABRIC ? fluid.objectGrip : 0)) * dt;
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
    const { scale } = this;
    const last = resolution - 1;
    let ix = ((x + HALF_EXTENT) * scale) | 0, iy = ((y + HALF_EXTENT) * scale) | 0, iz = ((z + HALF_EXTENT) * scale) | 0;
    ix = ix > last ? last : ix > 0 ? ix : 0;
    iy = iy > last ? last : iy > 0 ? iy : 0;
    iz = iz > last ? last : iz > 0 ? iz : 0;
    return this.coarse[(iz * resolution + iy) * resolution + ix]! - this.slack < within;
  }
}
