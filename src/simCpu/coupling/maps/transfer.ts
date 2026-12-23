// Mass goes from the particles into the maps, by the rules of maps/transfer.wgsl: a resting particle gives it up bit by
// bit, a hard hit throws a speck, a speck leaves all of its mass where it lands, and at a fine weave most of a particle
// soaks in and the rest comes out on the other side. Runs after the substep, on the contacts that it found.

import {
  ALIVE, CROSSED, FLUID_MASK, HIT, ON_FABRIC, type Particles, random, SEEPING, SIDE_MASK, SIDE_SHIFT, SPLATTER,
} from '../../fluid/particles';
import { type CpuMaps, FLUID, NUMBERS } from './maps';

/** What the fabric contact knows of each particle, by cell order (coupling/fabric.ts). */
export interface Contacts {
  /** The cell that the particle touches, or -1, and the place in it. */
  readonly cell: Int32Array;
  readonly u: Float64Array;
  readonly v: Float64Array;
  /** The point and the normal of the fabric there. */
  readonly surface: Float64Array;
}

/** A resting particle gives up mass every this many ticks. */
const SOAK_TICKS = 8;
/** A particle with less than this share of its mass is gone. */
export const GONE = 0.15;
/** A speck takes this share with it, the rest stays where the particle hit. */
const SPECK_MASS = 0.2;
/** Share of a particle that stays in a fine weave when it soaks through. */
const SEEP_STAYS = 0.75;

export function transfer(maps: CpuMaps, contacts: Contacts, particles: Particles, tick: number): void {
  const { numbers } = maps;
  const { cell, u, v, surface } = contacts;
  const { slot, bits, position, velocity, mass, flags, live } = particles;
  const volume = numbers[NUMBERS.volume]!;
  const radius = numbers[NUMBERS.contact]!;
  const soaks = numbers[NUMBERS.soaks]!;
  for (let i = 0; i < live; i++) {
    const s = slot[i]!;
    let f = flags[s]!;
    const hit = f & HIT;
    const seeping = f & SEEPING;
    flags[s] = f &= ~(HIT | SEEPING);
    const at = cell[i]!;
    const side = (f & SIDE_MASK) >> SIDE_SHIFT;
    let m = mass[s]!;
    if (at < 0 || side === 0 || !(bits[i]! & ON_FABRIC) || !(m > 0)) continue;
    // The normal on the particle's side of the fabric.
    const sign = side === 1 ? 1 : -1;
    const o = i * 6, p = s * 3;
    const nx = surface[o + 3]! * sign, ny = surface[o + 4]! * sign, nz = surface[o + 5]! * sign;
    const chance = (s * 7919 + tick) >>> 0;
    let out = 0;
    let speck = false;
    if (f & SPLATTER) {
      // Not while it still flies away from the hit that threw it.
      if (velocity[p]! * nx + velocity[p + 1]! * ny + velocity[p + 2]! * nz <= 0.05) {
        out = m;
        m = 0;
        speck = true;
      }
    } else if (hit && m * SPECK_MASS >= GONE
      && random(chance) < numbers[NUMBERS.fluids + 8 * (f & FLUID_MASK) + FLUID.splash]!) {
      out = m * (1 - SPECK_MASS);
      m *= SPECK_MASS;
      f |= SPLATTER;
      const tx = random(chance + 1) - 0.5, ty = random(chance + 2) - 0.5, tz = random(chance + 3) - 0.5;
      const ax = ny * tz - nz * ty, ay = nz * tx - nx * tz, az = nx * ty - ny * tx;
      const away = 0.25 + 0.35 * random(chance + 4);
      const across = (0.25 + 0.65 * random(chance + 5)) / Math.max(Math.sqrt(ax * ax + ay * ay + az * az), 1e-6);
      velocity[p] = nx * away + ax * across;
      velocity[p + 1] = ny * away + ay * across;
      velocity[p + 2] = nz * away + az * across;
      position[p] = position[p]! + nx * radius;
      position[p + 1] = position[p + 1]! + ny * radius;
      position[p + 2] = position[p + 2]! + nz * radius;
    } else if (seeping) {
      out = m * SEEP_STAYS;
      m -= out;
      const gap = (position[p]! - surface[o]!) * nx + (position[p + 1]! - surface[o + 1]!) * ny
        + (position[p + 2]! - surface[o + 2]!) * nz;
      position[p] = position[p]! - nx * (gap + radius);
      position[p + 1] = position[p + 1]! - ny * (gap + radius);
      position[p + 2] = position[p + 2]! - nz * (gap + radius);
      f = (f & ~SIDE_MASK) | ((3 - side) << SIDE_SHIFT) | CROSSED;
    } else if ((s + tick) % SOAK_TICKS === 0) {
      out = m * soaks;
      m -= out;
    }
    if (m < GONE && m > 0 && !(f & SPLATTER)) {
      out += m;
      m = 0;
    }
    mass[s] = m;
    flags[s] = m > 0 ? f : f & ~ALIVE;
    if (out > 0) maps.deposit(at, u[i]!, v[i]!, out * volume, f & FLUID_MASK, speck);
  }
}
