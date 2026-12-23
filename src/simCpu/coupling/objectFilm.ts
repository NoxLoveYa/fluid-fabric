// The wet trace on the object (objectFilm.wgsl): particles that touch it leave their colour in a volume over the space
// of the object, which the object material samples at its surface. A coarse volume, so that it is cheap to hand over.

import type { Settings } from '../../contracts/settings';
import { FLUID_IDS } from '../../contracts/settings';
import { HALF_EXTENT, type DistanceField } from '../../geometry/distanceField';
import { linearColor } from '../../sim/coupling/maps/params';
import type { Wipe } from '../../sim/fluid/params';
import { smoothstep } from '../fabric/solver';
import { ADHERES, FLUID_MASK, type Particles, random } from '../fluid/particles';
import { readField } from './object';

/** Voxels on a side. */
export const FILM_SIZE = 48;
const FULL = 1024;
/** A particle that touches the object leaves this much in a tick, shared by the eight voxels around the spot. */
const LEAVES = 40;
/** The volume dries in this many slices, one in each tick. */
const SLICES = 32;
/** Each tick traces one in this many particles, with as many times the amount. */
const TRACE_EVERY = 2;

export class ObjectFilm {
  /** RGBA8: premultiplied linear colour, amount. */
  readonly data = new Uint8Array(FILM_SIZE ** 3 * 4);
  /** Whether `data` has changed since it was last handed over. */
  changed = false;
  /** By voxel: the amount in 1/1024, then the fluid (2 bits). */
  private readonly voxels = new Uint32Array(FILM_SIZE ** 3);
  /** By slice of the volume: voxels that hold something. */
  private readonly held = new Int32Array(SLICES);
  private colors: (readonly [number, number, number])[] = [];
  private strength: number[] = [];
  private drying: number[] = [];
  private ticks = 0;
  private readonly sample = new Float64Array(4);

  constructor(private readonly field: DistanceField, private readonly reach: number) {}

  plan(settings: Readonly<Settings>): void {
    this.colors = FLUID_IDS.map((id) => linearColor(settings[`fluid.${id}.color`]));
    this.strength = FLUID_IDS.map((id) => settings[`fluid.${id}.stainStrength`]);
    this.drying = FLUID_IDS.map((id) => settings[`fluid.${id}.dryingSpeed`]);
  }

  clear(): void {
    this.voxels.fill(0);
    this.data.fill(0);
    this.held.fill(0);
    this.changed = true;
  }

  tick(particles: Particles, dt: number): void {
    this.ticks++;
    this.trace(particles);
    this.dry(dt);
  }

  /** A tick without fluid. */
  dryOnly(dt: number): void {
    this.ticks++;
    this.dry(dt);
  }

  /** One tick under the brush, as fast as the film of the fabric goes (maps/maps.ts). */
  wipe({ origin: [ox, oy, oz], direction: [dx, dy, dz], radius, reach }: Wipe): void {
    const { voxels, held } = this;
    const step = (2 * HALF_EXTENT) / FILM_SIZE;
    const perSlice = Math.ceil(FILM_SIZE / SLICES) * FILM_SIZE ** 2;
    for (let slice = 0; slice < SLICES; slice++) {
      if (held[slice] === 0) continue;
      for (let voxel = slice * perSlice, end = voxel + perSlice; voxel < end; voxel++) {
        const word = voxels[voxel]!;
        if (word === 0) continue;
        const ax = ((voxel % FILM_SIZE) + 0.5) * step - HALF_EXTENT - ox;
        const ay = ((Math.floor(voxel / FILM_SIZE) % FILM_SIZE) + 0.5) * step - HALF_EXTENT - oy;
        const az = (Math.floor(voxel / FILM_SIZE ** 2) + 0.5) * step - HALF_EXTENT - oz;
        const along = Math.min(reach, Math.max(0, ax * dx + ay * dy + az * dz));
        const away = Math.hypot(ax - dx * along, ay - dy * along, az - dz * along);
        const under = 1 - smoothstep(0.6, 1, away / Math.max(radius, 1e-6));
        if (under <= 0) continue;
        const left = Math.floor((word >>> 2) * (1 - 0.25 * under));
        if (left === 0) held[slice]!--;
        this.store(voxel, left, word & 3);
      }
    }
  }

  private trace({ x, bits, share, live }: Particles): void {
    const { field, voxels, reach, sample } = this;
    const size = FILM_SIZE;
    for (let i = this.ticks % TRACE_EVERY; i < live; i += TRACE_EVERY) {
      const mass = share[i]!;
      // Only what a contact has marked as near a surface can be within the reach of the object.
      if (!(mass > 0) || !(bits[i]! & ADHERES)) continue;
      let px = x[i * 3]!, py = x[i * 3 + 1]!, pz = x[i * 3 + 2]!;
      readField(field, px, py, pz, sample);
      const distance = sample[3]!;
      if (distance >= reach) continue;
      const gx = sample[0]!, gy = sample[1]!, gz = sample[2]!;
      const back = distance / Math.max(Math.sqrt(gx * gx + gy * gy + gz * gz), 1e-6);
      px -= gx * back;
      py -= gy * back;
      pz -= gz * back;
      const scale = size / (2 * HALF_EXTENT);
      const ax = (px + HALF_EXTENT) * scale - 0.5, ay = (py + HALF_EXTENT) * scale - 0.5;
      const az = (pz + HALF_EXTENT) * scale - 0.5;
      if (ax < 0 || ay < 0 || az < 0 || ax >= size - 1 || ay >= size - 1 || az >= size - 1) continue;
      const bx = Math.floor(ax), by = Math.floor(ay), bz = Math.floor(az);
      const fx = ax - bx, fy = ay - by, fz = az - bz;
      const fluid = bits[i]! & FLUID_MASK;
      // A fluid that stains little leaves a faint trace.
      const most = Math.floor(FULL * (0.2 + 0.8 * this.strength[fluid]!));
      for (let k = 0; k < 8; k++) {
        const weight = (k & 1 ? fx : 1 - fx) * (k & 2 ? fy : 1 - fy) * (k & 4 ? fz : 1 - fz);
        const more = Math.floor(LEAVES * TRACE_EVERY * mass * weight + 0.5);
        const voxel = ((bz + (k >> 2)) * size + by + ((k >> 1) & 1)) * size + bx + (k & 1);
        const word = voxels[voxel]!;
        const amount = word >>> 2;
        if (more === 0 || amount >= most) continue;
        if (word === 0) this.held[this.sliceOf(voxel)]!++;
        const kind = word === 0 ? fluid : word & 3;
        this.store(voxel, amount + more, kind);
      }
    }
  }

  /** Water dries away; a fluid that stains stays for minutes. One slice of the volume takes its turn in each tick. */
  private dry(dt: number): void {
    const slice = this.ticks % SLICES;
    if (this.held[slice] === 0) return;
    const { voxels } = this;
    const layers = Math.ceil(FILM_SIZE / SLICES);
    const area = FILM_SIZE * FILM_SIZE;
    for (let voxel = slice * layers * area, end = Math.min(voxel + layers * area, voxels.length); voxel < end; voxel++) {
      const word = voxels[voxel]!;
      if (word === 0) continue;
      const fluid = word & 3;
      const stays = 1 - this.strength[fluid]!;
      const loss = FULL * 0.5 * this.drying[fluid]! * stays * stays * dt * SLICES;
      // Rounded by chance, so that a slow loss is not rounded to none.
      const gone = Math.floor(loss + random((voxel + Math.imul(this.ticks, 7919)) >>> 0));
      if (gone === 0) continue;
      const left = Math.max((word >>> 2) - gone, 0);
      if (left === 0) this.held[slice]!--;
      this.store(voxel, left, fluid);
    }
  }

  private sliceOf(voxel: number): number {
    return Math.floor(voxel / (Math.ceil(FILM_SIZE / SLICES) * FILM_SIZE * FILM_SIZE));
  }

  private store(voxel: number, amount: number, fluid: number): void {
    this.voxels[voxel] = amount === 0 ? 0 : amount * 4 + fluid;
    const a = Math.min(amount, FULL) / FULL;
    const color = this.colors[fluid]!;
    const at = voxel * 4;
    this.data[at] = Math.round(color[0] * a * 255);
    this.data[at + 1] = Math.round(color[1] * a * 255);
    this.data[at + 2] = Math.round(color[2] * a * 255);
    this.data[at + 3] = Math.round(a * 255);
    this.changed = true;
  }
}
