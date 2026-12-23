// Contact of the particles with the fabric, with the rules of src/sim/coupling/contact.wgsl: the side of each particle,
// the openings, the push on the threads, and friction and adhesion on the moving surface.

import type { TierSpec } from '../../contracts/quality';
import { FLUID_IDS, type Settings } from '../../contracts/settings';
import { weaveCells } from '../../contracts/weave';
import type { FabricGrid } from '../../geometry/fabricGrid';
import { sideReach, writeCoupling } from '../../sim/coupling/params';
import { fluidNumbers, type FluidNumbers } from '../../sim/fluid/fluidParams';
import { DEAD, smoothstep, type FabricSolver } from '../fabric/solver';
import {
  ADHERES, CROSSED, FLUID_MASK, HIT, NEAR_FABRIC, ON_FABRIC, type Particles, random, SEEPING, SIDE_MASK, SIDE_SHIFT, SPLATTER,
  TOUCHED_FABRIC,
} from '../fluid/particles';
import type { FluidContact } from '../fluid/solver';
import type { Contacts } from './maps/transfer';
import { NearestFabric } from './nearest';
import { PULL_MOST } from './object';
import { Openings } from './openings';

// Where writeCoupling puts its numbers, in floats.
const RADIUS = 4;
const ADHESION_REACH = 5;
const HASH_CELL = 7;
const SEEP_CHANCE = 10;
const FLUIDS = 20;
const PER_FLUID = 8;
const [ADHESION, FRICTION, PASS, MASS_RATIO, FILM_SHARE, FILM_BREAK, GRIP, SHEAR_OFF] = [0, 1, 2, 3, 4, 5, 6, 7];
/** After the fluids, four floats for each: the share of `held` and the extra depth of a firm fluid. */
const HOLDS = FLUIDS + FLUID_IDS.length * PER_FLUID;
const FIRM_PULL_LESS = 0.5;

// The film in an opening, as the GPU holds it: it pushes four times in a tick, in two substeps of half the length, so
// that each push holds twice as well, and it has two chances to break in a substep. Here is one push in a tick.
const FILM_PUSHES = 8;
const BREAK_DRAWS = 2;
/**
 * Behind an opening, a particle this many contact radii deep is through. The GPU asks for one radius after a substep
 * half as long, so that the same speed punches through here and there.
 */
const THROUGH_DEPTH = 3;
/** A particle that hits the fabric faster than this may splash. */
const SPLASH_SPEED = 1.6;

/** Of the last `movement`. */
const moved = new Float64Array(3);

/** The velocity of the fabric at the contact of particle `i`, into `moved`. */
function movement(
  { position: p, previous: q }: Pick<FabricSolver, 'position' | 'previous'>, corner: ArrayLike<number>,
  weight: ArrayLike<number>, inner: number, i: number,
): void {
  const rate = 1 / inner;
  let x = 0, y = 0, z = 0;
  for (let k = i * 3; k < i * 3 + 3; k++) {
    const c = corner[k]! * 4;
    const w = weight[k]! * rate;
    x += (p[c]! - q[c]!) * w;
    y += (p[c + 1]! - q[c + 1]!) * w;
    z += (p[c + 2]! - q[c + 2]!) * w;
  }
  moved[0] = x;
  moved[1] = y;
  moved[2] = z;
}

export class FabricContact implements FluidContact, Contacts {
  private readonly nearest: NearestFabric;
  private readonly openings = new Openings();
  /**
   * By slot, for a particle that has a side: the nearest vertex, and the triangle it was last found at (as
   * NearestFabric.stays takes it).
   */
  private readonly known: Int32Array;
  private readonly last: Int32Array;
  /**
   * By cell order, filled by find for the rest of the substep, in which the fabric does not move: the cell that the
   * particle touches (or -1), the place in it, and the corners, their weights, the point and the normal there.
   */
  readonly cell: Int32Array;
  readonly u: Float64Array;
  readonly v: Float64Array;
  private readonly corner: Int32Array;
  private readonly weight: Float64Array;
  readonly surface: Float64Array;
  private numbers = new Float32Array(0);
  /** By cell, made when first asked for in a substep: the stretch of the cell and the half width of its threads. */
  private readonly stretch: Float64Array;
  private readonly stretched: Int32Array;
  /** Seconds of the inner step of the fabric, whose last movement is its velocity. */
  private inner = 1;
  /** Seconds of a substep of the fluid. */
  private dt = 0;
  private type: Settings['fabric.type'] = 'nylon';
  private readonly reach: number;
  private substeps = 0;

  constructor(
    private readonly fabric: FabricSolver, private readonly grid: FabricGrid, private readonly tier: TierSpec,
  ) {
    const { maxParticles: capacity, particleSpacing: spacing } = tier;
    this.nearest = new NearestFabric(fabric);
    this.known = new Int32Array(capacity);
    this.last = new Int32Array(capacity);
    this.corner = new Int32Array(capacity * 3);
    this.weight = new Float64Array(capacity * 3);
    this.surface = new Float64Array(capacity * 6);
    this.cell = new Int32Array(capacity).fill(-1);
    this.u = new Float64Array(capacity);
    this.v = new Float64Array(capacity);
    this.reach = sideReach(spacing);
    this.stretch = new Float64Array(fabric.count * 3);
    this.stretched = new Int32Array(fabric.count);
  }

  /** Once per frame: the numbers of the substeps. */
  plan(settings: Readonly<Settings>, dt: number, inner: number): void {
    this.type = settings['fabric.type'];
    const netSize = settings['fabric.netSize'];
    this.inner = inner;
    this.dt = dt;
    this.numbers = new Float32Array(writeCoupling(this.grid, this.tier, settings, dt, inner));
    FLUID_IDS.forEach((id, kind) => {
      const fluid = FLUIDS + kind * PER_FLUID;
      // A firm lump holds by its friction, and the full pull on top squeezes it too dense.
      const most = PULL_MOST * (1 - FIRM_PULL_LESS * fluidNumbers(settings, id, dt).firm);
      this.numbers[fluid + FILM_SHARE] = 1 - (1 - this.numbers[fluid + FILM_SHARE]!) ** FILM_PUSHES;
      this.numbers[fluid + FILM_BREAK] = 1 - (1 - this.numbers[fluid + FILM_BREAK]!) ** BREAK_DRAWS;
      this.numbers[fluid + ADHESION] = Math.min(this.numbers[fluid + ADHESION]!, most);
    });
    this.openings.plan(
      this.type, weaveCells(this.grid.uvWorldSize, netSize), netSize, settings['fabric.threadThickness'],
    );
  }

  /** A particle that has no side yet gets the one it is on now, before either body moves. */
  start(particles: Particles): void {
    const { nearest, known, reach } = this;
    const { start, bits, slot, live } = particles;
    const radius = this.numbers[RADIUS]!;
    this.substeps++;
    nearest.moved(this.numbers[HASH_CELL]!);
    for (let i = 0; i < live; i++) {
      const flags = bits[i]! & ~(ON_FABRIC | NEAR_FABRIC);
      bits[i] = flags;
      if (flags & SIDE_MASK) continue;
      const x = start[i * 3]!, y = start[i * 3 + 1]!, z = start[i * 3 + 2]!;
      const vertex = nearest.search(x, y, z);
      if (vertex < 0) continue;
      nearest.closest(vertex, x, y, z);
      if (nearest.distance2 > reach * reach) continue;
      nearest.triangle(nearest.cell, nearest.u, nearest.v);
      const ox = x - nearest.point[0]!, oy = y - nearest.point[1]!, oz = z - nearest.point[2]!;
      const nx = nearest.normal[0]!, ny = nearest.normal[1]!, nz = nearest.normal[2]!;
      if (nearest.beyondBorder(nearest.cell, nearest.v, nx, ny, nz, ox, oy, oz, radius)) continue;
      const out = ox * nx + oy * ny + oz * nz >= 0;
      bits[i] = flags | ((out ? 1 : 2) << SIDE_SHIFT);
      known[slot[i]!] = vertex;
      this.last[slot[i]!] = triangleOf(nearest);
    }
  }

  /** The contact point of each particle that has a side, after the fabric has moved. */
  find(particles: Particles): void {
    const { nearest, known, last, cell, corner, weight, surface, reach } = this;
    const { x, bits, slot, live } = particles;
    nearest.moved(this.numbers[HASH_CELL]!);
    for (let i = 0; i < live; i++) {
      cell[i] = -1;
      if (!(bits[i]! & SIDE_MASK)) continue;
      const px = x[i * 3]!, py = x[i * 3 + 1]!, pz = x[i * 3 + 2]!;
      const s = slot[i]!;
      if (!nearest.stays(last[s]!, px, py, pz, reach)) {
        const vertex = nearest.walk(known[s]!, px, py, pz);
        nearest.closest(vertex, px, py, pz);
        // Too far away to remember the side.
        if (nearest.distance2 > reach * reach) {
          bits[i] = bits[i]! & ~SIDE_MASK;
          continue;
        }
        known[s] = vertex;
        last[s] = triangleOf(nearest);
      }
      cell[i] = nearest.cell;
      this.u[i] = nearest.u;
      this.v[i] = nearest.v;
      nearest.triangle(nearest.cell, nearest.u, nearest.v);
      for (let k = 0; k < 3; k++) {
        corner[i * 3 + k] = nearest.corner[k]!;
        weight[i * 3 + k] = nearest.weight[k]!;
        surface[i * 6 + k] = nearest.point[k]!;
        surface[i * 6 + 3 + k] = nearest.normal[k]!;
      }
    }
  }

  /** After the object: the fabric has the last word on the side. */
  apply(particles: Particles): void {
    const { nearest, numbers, cell, corner, weight, surface, reach } = this;
    const { x, bits, share, slot, live } = particles;
    const { state, push } = this.fabric;
    const radius = numbers[RADIUS]!;
    const far = numbers[ADHESION_REACH]!;
    for (let i = 0; i < live; i++) {
      const at = cell[i]!;
      if (at < 0) continue;
      let flags = bits[i]!;
      let side = (flags & SIDE_MASK) >> SIDE_SHIFT;
      if (side === 0) continue;
      const u = this.u[i]!, v = this.v[i]!;
      const o6 = i * 6;
      const nx = surface[o6 + 3]!, ny = surface[o6 + 4]!, nz = surface[o6 + 5]!;
      let px = x[i * 3]!, py = x[i * 3 + 1]!, pz = x[i * 3 + 2]!;
      const ox = px - surface[o6]!, oy = py - surface[o6 + 1]!, oz = pz - surface[o6 + 2]!;
      let s = side === 1 ? 1 : -1;
      let gap = s * (ox * nx + oy * ny + oz * nz);
      if (gap >= far || ox * ox + oy * oy + oz * oz > reach * reach
        || nearest.beyondBorder(at, v, nx, ny, nz, ox, oy, oz, radius)) continue;
      // Nothing is pushed at a hole, and a particle that has passed it is on the other side from then on.
      if ((state[nearest.vertexAt(at % this.fabric.columns, Math.floor(at / this.fabric.columns))]! & DEAD) !== 0) {
        if (gap < 0) bits[i] = (flags & ~SIDE_MASK) | ((3 - side) << SIDE_SHIFT) | CROSSED;
        continue;
      }
      flags |= NEAR_FABRIC;
      if (gap >= radius) {
        // Friction holds through the whole contact layer: on a steep side the threads push a particle only now and then.
        if (gap < 1.5 * radius) {
          flags |= ON_FABRIC;
          if (!(flags & SPLATTER)) this.held(particles, i, nx, ny, nz);
        }
        bits[i] = flags;
        continue;
      }

      const fluid = FLUIDS + (flags & FLUID_MASK) * PER_FLUID;
      const open = this.clearance(at, u, v);
      // The threads push all the way out. An opening that the particle fits through holds only a weak film, which a
      // moving or a heavy particle pushes through, and which breaks by itself after a short while.
      let part = 1;
      let through = false;
      if (open > numbers[fluid + PASS]!) {
        part = numbers[fluid + FILM_SHARE]!;
        // A firm lump has to bulge further.
        const deeper = numbers[HOLDS + (flags & FLUID_MASK) * 4 + 1]!;
        through = gap < -(THROUGH_DEPTH + deeper) * radius
          || random(this.chanceOf(slot[i]!)) < numbers[fluid + FILM_BREAK]!;
      } else if (open > 0 && random(this.chanceOf(slot[i]!)) < numbers[SEEP_CHANCE]!) {
        // A fine weave soaks through slowly: the maps take most of the particle and put the rest behind it.
        flags |= SEEPING;
      }
      if (through) {
        side = 3 - side;
        s = -s;
        gap = -gap;
        flags |= CROSSED;
        // A particle that was not yet behind the fabric is put there.
        if (gap > 0) {
          const out = s * Math.max(radius - gap, 0);
          px += nx * out;
          py += ny * out;
          pz += nz * out;
        }
      } else {
        const depth = (radius - gap) * part;
        const cx = nx * s * depth, cy = ny * s * depth, cz = nz * s * depth;
        px += cx;
        py += cy;
        pz += cz;
        flags |= ON_FABRIC | TOUCHED_FABRIC;
        // The reaction on the fabric. A particle that is put back from far behind pushes no harder.
        const gain = -Math.min(1, radius / Math.max(Math.abs(depth), 1e-9)) * numbers[fluid + MASS_RATIO]! * share[i]!;
        for (let k = i * 3; k < i * 3 + 3; k++) {
          const o = corner[k]! * 3;
          const w = weight[k]! * gain;
          push[o] = push[o]! + cx * w;
          push[o + 1] = push[o + 1]! + cy * w;
          push[o + 2] = push[o + 2]! + cz * w;
        }
      }
      x[i * 3] = px;
      x[i * 3 + 1] = py;
      x[i * 3 + 2] = pz;
      if (!through && !(flags & SPLATTER)) this.held(particles, i, nx, ny, nz);
      bits[i] = (flags & ~SIDE_MASK) | (side << SIDE_SHIFT);
    }
  }

  /**
   * Static friction of an elastic fluid: takes back a share of its sliding over the moving fabric. A surface that is
   * flung about shears it off, as in `velocity`.
   */
  private held(particles: Particles, i: number, nx: number, ny: number, nz: number): void {
    const { x, start, bits } = particles;
    const kind = bits[i]! & FLUID_MASK;
    const share = this.numbers[HOLDS + kind * 4]!;
    if (!(share > 0)) return;
    movement(this.fabric, this.corner, this.weight, this.inner, i);
    const sx = moved[0]!, sy = moved[1]!, sz = moved[2]!;
    const shear = this.numbers[FLUIDS + kind * PER_FLUID + SHEAR_OFF]!;
    const taken = share * (1 - smoothstep(shear, shear + 1, Math.sqrt(sx * sx + sy * sy + sz * sz)));
    const i3 = i * 3;
    const rx = x[i3]! - start[i3]! - sx * this.dt;
    const ry = x[i3 + 1]! - start[i3 + 1]! - sy * this.dt;
    const rz = x[i3 + 2]! - start[i3 + 2]! - sz * this.dt;
    const out = rx * nx + ry * ny + rz * nz;
    x[i3] = x[i3]! - (rx - nx * out) * taken;
    x[i3 + 1] = x[i3 + 1]! - (ry - ny * out) * taken;
    x[i3 + 2] = x[i3 + 2]! - (rz - nz * out) * taken;
  }


  /** Friction and adhesion against the moving fabric, on the velocity that the object has already had its part of. */
  velocity(particles: Particles, _fluids: readonly FluidNumbers[], dt: number): void {
    const { numbers, cell, corner, weight, surface } = this;
    const { bits, share, slot, v, velocity, live } = particles;
    const { fabric, inner } = this;
    const { push } = fabric;
    for (let i = 0; i < live; i++) {
      const at = cell[i]!;
      const flags = bits[i]!;
      if (at < 0 || !(flags & NEAR_FABRIC) || flags & SPLATTER) continue;
      const first = i * 3;
      const s = (flags & SIDE_MASK) >> SIDE_SHIFT === 1 ? 1 : -1;
      movement(fabric, corner, weight, inner, i);
      const sx = moved[0]!, sy = moved[1]!, sz = moved[2]!;
      const fluid = FLUIDS + (flags & FLUID_MASK) * PER_FLUID;
      const nx = surface[i * 6 + 3]!, ny = surface[i * 6 + 4]!, nz = surface[i * 6 + 5]!;
      let vx = v[i * 3]!, vy = v[i * 3 + 1]!, vz = v[i * 3 + 2]!;
      const rx = vx - sx, ry = vy - sy, rz = vz - sz;
      const away = s * (rx * nx + ry * ny + rz * nz);
      const pace = Math.sqrt(sx * sx + sy * sy + sz * sz);
      // A pulled surface drags the film along with it. A surface that is flung about shears it off instead, or the fluid
      // would fly off with it.
      const shear = numbers[fluid + SHEAR_OFF]!;
      const friction = numbers[fluid + FRICTION]!;
      const grip = friction + (numbers[fluid + GRIP]! - friction)
        * smoothstep(0.05, 0.3, pace) * (1 - smoothstep(shear, shear + 1, pace));
      if (flags & ON_FABRIC) {
        const along = rx * nx + ry * ny + rz * nz;
        vx -= (rx - nx * along) * grip;
        vy -= (ry - ny * along) * grip;
        vz -= (rz - nz * along) * grip;
      }
      // What is sticky does not lift off as fast as it arrived, nor when the surface is pulled out from under it.
      if (away > 0) {
        const held = s * away * grip;
        vx -= nx * held;
        vy -= ny * held;
        vz -= nz * held;
      }
      const draw = s * numbers[fluid + ADHESION]! * dt;
      vx -= nx * draw;
      vy -= ny * draw;
      vz -= nz * draw;
      // The threads are pulled towards the particle as hard as it is towards them.
      const reaction = draw * dt * numbers[fluid + MASS_RATIO]! * share[i]!;
      for (let k = first; k < first + 3; k++) {
        const o = corner[k]! * 3;
        const w = weight[k]! * reaction;
        push[o] = push[o]! + nx * w;
        push[o + 1] = push[o + 1]! + ny * w;
        push[o + 2] = push[o + 2]! + nz * w;
      }
      v[i * 3] = vx;
      v[i * 3 + 1] = vy;
      v[i * 3 + 2] = vz;
      // A fall onto the fabric throws specks, which the maps decide (maps/transfer.ts). The fabric's own speed is left
      // out, so that a release does not.
      const b = slot[i]! * 3;
      const ux = velocity[b]!, uy = velocity[b + 1]!, uz = velocity[b + 2]!;
      const hit = flags & ON_FABRIC && -s * (ux * nx + uy * ny + uz * nz) > SPLASH_SPEED ? HIT : 0;
      bits[i] = flags | ADHERES | hit;
      // The fluid limits how much speed a particle at a surface gains over its old one (finalize). A surface that
      // moves may give it its own speed.
      if (pace * pace > ux * ux + uy * uy + uz * uz) {
        velocity[b] = sx;
        velocity[b + 1] = sy;
        velocity[b + 2] = sz;
      }
    }
  }

  /** How open the weave is at the contact of a particle, with the stretch of its cell. */
  private clearance(cell: number, u: number, v: number): number {
    if (this.type === 'latex') return -1;
    const { columns, cellRows } = this.fabric;
    const { stretch } = this;
    const i = cell % columns;
    const j = (cell - i) / columns;
    const o = cell * 3;
    if (this.stretched[cell] !== this.substeps) {
      this.stretched[cell] = this.substeps;
      const { rest, position: p } = this.fabric;
      const a = cell * 4;
      const east = this.nearest.vertexAt(i + 1, j) * 4;
      const north = this.nearest.vertexAt(i, j + 1) * 4;
      stretch[o] = lengthBetween(p, a, east) / rest[cell * 6]!;
      stretch[o + 1] = lengthBetween(p, a, north) / rest[cell * 6 + 1]!;
      stretch[o + 2] = this.openings.halfWidth(stretch[o]!, stretch[o + 1]!);
    }
    return this.openings.clearance(
      (i + u) / columns, (j + v) / cellRows, stretch[o + 2]!, stretch[o]!, stretch[o + 1]!,
    );
  }

  /** A seed that differs from particle to particle and substep to substep. */
  private chanceOf(slot: number): number {
    return (Math.imul(slot, 40503) ^ Math.imul(this.substeps, 0x9e3779b1)) >>> 0;
  }
}

/** The triangle of the last `closest`, as NearestFabric.stays takes it. */
function triangleOf(nearest: NearestFabric): number {
  return nearest.cell * 2 + (nearest.v <= nearest.u ? 0 : 1);
}

function lengthBetween(p: Float32Array | Float64Array, a: number, b: number): number {
  const x = p[a]! - p[b]!, y = p[a + 1]! - p[b + 1]!, z = p[a + 2]! - p[b + 2]!;
  return Math.sqrt(x * x + y * y + z * z);
}
