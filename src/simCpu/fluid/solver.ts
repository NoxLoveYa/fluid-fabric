// The fluid of the CPU simulation: position based fluids with the substep order of the GPU one (docs/SIMULATION.md,
// "Frame order"). `begin` moves the particles to where they are predicted and sorts them; the fabric takes its steps;
// `solve` corrects them.

import { TIER_SPECS } from '../../contracts/quality';
import { FLUID_IDS, type Settings, type TierId } from '../../contracts/settings';
import type { PointerSample, Vec3 } from '../../contracts/simulation';
import { contactRadius } from '../../sim/coupling/params';
import { HALF_EXTENT, type DistanceField } from '../../geometry/distanceField';
import type { Stream } from '../../sim/fluid/emission';
import { type Poke, type Wipe, wipeDistance } from '../../sim/fluid/params';
import { fluidNumbers, type FluidNumbers } from '../../sim/fluid/fluidParams';
import { ObjectContact } from '../coupling/object';
import { Density } from './density';
import { Emitter } from './emit';
import { Finalize } from './finalize';
import { Jiggle } from './jiggle';
import { Neighbours } from './neighbours';
import { FluidOutput } from './output';
import { ALIVE, FLUID_MASK, KERNEL, Particles } from './particles';
import { PourPointer } from './pour';
import { Springs } from './springs';

/**
 * Poly6 sum and squared spiky gradients of a particle in a cubic lattice at rest spacing (latticeSums of
 * src/sim/fluid/params.ts, with the kernel radius of this solver).
 */
function lattice(spacing: number): { density: number; gradients: number } {
  let density = 0;
  let gradients = 0;
  for (let x = -2; x <= 2; x++) {
    for (let y = -2; y <= 2; y++) {
      for (let z = -2; z <= 2; z++) {
        const q = Math.hypot(x, y, z) / KERNEL;
        if (q >= 1) continue;
        density += (1 - q * q) ** 3;
        if (q > 0) gradients += ((9.142857 * (1 - q) ** 2) / (KERNEL * spacing)) ** 2;
      }
    }
  }
  return { density, gradients };
}
/** Speed in units/s that the corrections of one substep may add to a particle at a surface. */
const ADDED_SPEED = 0.02;
/** Particles that fall below this height are removed. */
const GONE_BELOW = -1.8;

/** A cone of air: the eye of the pointer, its ray, the radius at the eye and the acceleration on the axis. */
export interface Blow {
  readonly centre: Vec3;
  readonly vector: Vec3;
  readonly radius: number;
  readonly strength: number;
}

/** What the fabric coupling adds to the stages of a substep. */
export interface FluidContact {
  /** After the sort, before the fabric moves. */
  start(particles: Particles): void;
  /** After the fabric has moved. */
  find(particles: Particles): void;
  /** Each iteration, after the object. */
  apply(particles: Particles): void;
  /** After the velocities against the object. */
  velocity(particles: Particles, fluids: readonly FluidNumbers[], dt: number): void;
}

export class CpuFluid {
  /** Particles removed because they held a bad number, since the start. */
  bad = 0;
  readonly particles: Particles;
  readonly output: FluidOutput;
  readonly spacing: number;
  private readonly neighbours: Neighbours;
  private readonly density: Density;
  private readonly springs: Springs;
  private readonly finalize: Finalize;
  private readonly emitter: Emitter;
  private readonly object: ObjectContact;
  private readonly jiggle: Jiggle;
  private readonly pointer = new PourPointer();
  /** The held poke of this frame, which dents a firm fluid. */
  private poke: Poke | null = null;
  /** Predicted positions by slot, for the sort. */
  private readonly guess: Float64Array;
  private readonly lattice: { density: number; gradients: number };
  private fluids: FluidNumbers[] = [];
  private settings: Readonly<Settings> | null = null;
  private dt = 0;
  private pour: Stream | null = null;
  private gravity: Vec3 = [0, 0, 0];
  private substep = 0;
  private substeps = 0;
  private done = 0;
  /** Where the nozzle is, while the pour pointer is held. */
  nozzle: { position: Vec3; fluid: Stream['fluid'] } | null = null;

  constructor(private readonly field: DistanceField, tier: TierId, private readonly seed: number) {
    const { maxParticles: capacity, particleSpacing: spacing } = TIER_SPECS[tier];
    this.spacing = spacing;
    this.particles = new Particles(capacity);
    this.output = new FluidOutput(capacity, spacing);
    this.jiggle = new Jiggle(capacity, field, spacing, contactRadius(spacing));
    this.neighbours = new Neighbours(capacity);
    this.density = new Density(capacity, this.neighbours.other.length);
    this.springs = new Springs(capacity);
    this.finalize = new Finalize(capacity);
    this.emitter = new Emitter(capacity, spacing);
    this.object = new ObjectContact(field, spacing, contactRadius(spacing), 2 * spacing);
    this.guess = new Float64Array(capacity * 3);
    this.lattice = lattice(spacing);
  }

  /** Live particles of the last substep. */
  get live(): number {
    return this.particles.live;
  }

  /** Whether there is anything to move or draw. */
  get active(): boolean {
    return this.emitter.ring.used > 0 || this.pour !== null;
  }

  handle(samples: readonly PointerSample[]): void {
    this.pointer.handle(samples);
  }

  /** The brush of a held wipe pointer, for a frame of `ticks` ticks. */
  brush(radius: number, ticks: number): Wipe | null {
    return this.pointer.brush(this.field, radius, ticks);
  }

  /** Removes the particles under the brush. */
  erase(brush: Wipe): void {
    const { position, mass, flags } = this.particles;
    for (let s = 0; s < this.emitter.ring.used; s++) {
      if (!(mass[s]! > 0)) continue;
      if (wipeDistance(brush, position[s * 3]!, position[s * 3 + 1]!, position[s * 3 + 2]!) >= brush.radius) continue;
      mass[s] = 0;
      flags[s] = flags[s]! & ~ALIVE;
    }
  }

  /** The most particles that may live; new ones replace the oldest. */
  setBudget(particles: number): void {
    const size = Math.max(0, Math.min(this.particles.capacity, Math.floor(particles)));
    if (size === this.emitter.ring.budget) return;
    const emptied = this.emitter.resize(size);
    if (emptied) this.particles.mass.fill(0, ...emptied);
  }

  /** Removes live particles beyond this many, the oldest first: those that new ones would replace next. */
  keep(most: number): void {
    const { mass, flags } = this.particles;
    const { used } = this.emitter.ring;
    let extra = -most;
    for (let s = 0; s < used; s++) if (mass[s]! > 0) extra++;
    for (let k = 0; k < used && extra > 0; k++) {
      const s = (this.emitter.oldest + k) % used;
      if (!(mass[s]! > 0)) continue;
      mass[s] = 0;
      flags[s] = flags[s]! & ~ALIVE;
      extra--;
    }
  }

  clear(): void {
    this.particles.clear();
    this.springs.clear();
    this.jiggle.clear();
    this.emitter.clear();
    this.pointer.clear();
    this.output.clear();
    this.nozzle = null;
    this.pour = null;
  }

  /** Once per frame, with the substeps that it has: the numbers of the fluids and the stream of the pour. */
  plan(settings: Readonly<Settings>, gravity: Vec3, dt: number, substeps: number, seconds: number): void {
    if (settings !== this.settings || dt !== this.dt) {
      this.settings = settings;
      this.dt = dt;
      this.fluids = FLUID_IDS.map((id) => fluidNumbers(settings, id, dt));
      this.finalize.plan(this.fluids);
    }
    this.gravity = gravity;
    this.poke = this.pointer.poke(this.field, settings['tool.radius'], settings['tool.strength']);
    this.substeps = substeps;
    this.substep = 0;
    this.pour = this.pointer.stream(this.field, settings, gravity, seconds);
    this.nozzle = this.pour && { position: this.pour.position, fluid: this.pour.fluid };
    if (!this.pour) this.emitter.stop();
  }

  /** New particles, gravity and blow, and the sort into cells. */
  begin(blow: Blow | null, contact: FluidContact | null): void {
    const { particles, emitter, guess, dt, gravity } = this;
    if (this.pour && emitter.ring.budget > 0) {
      emitter.emit(
        particles, this.springs, this.pour, this.substep, this.substeps, dt, gravity,
        Math.imul(this.seed + 1, 0x9e3779b1) + this.done,
      );
    }
    this.done++;
    this.substep++;
    if (this.substep === this.substeps && this.pour) emitter.remember(this.pour);

    const { position, velocity, mass, flags } = particles;
    const used = emitter.ring.used;
    const fastest = (1.2 * this.spacing) / dt;
    const air = blow ? blow.strength : 0;
    for (let s = 0; s < used; s++) {
      if (!(mass[s]! > 0)) continue;
      const i = s * 3;
      const x = position[i]!, y = position[i + 1]!, z = position[i + 2]!;
      let vx = velocity[i]!, vy = velocity[i + 1]!, vz = velocity[i + 2]!;
      // Below the scene, or beyond the sides of the distance field cube, there is no puddle. A bad number goes too.
      const finite = Number.isFinite(x + y + z + vx + vy + vz);
      if (!(finite && y >= GONE_BELOW && Math.abs(x) <= HALF_EXTENT && Math.abs(z) <= HALF_EXTENT)) {
        // Only the bad numbers are counted, as on the GPU.
        if (!finite) this.bad++;
        mass[s] = 0;
        flags[s] = flags[s]! & ~ALIVE;
        continue;
      }
      vx += gravity[0] * dt;
      vy += gravity[1] * dt;
      vz += gravity[2] * dt;
      if (air > 0) {
        const [ox, oy, oz] = blow!.centre;
        const [dx, dy, dz] = blow!.vector;
        const along = (x - ox) * dx + (y - oy) * dy + (z - oz) * dz;
        if (along > 0) {
          const across = Math.hypot(x - ox - dx * along, y - oy - dy * along, z - oz - dz * along)
            / (blow!.radius + 0.1 * along);
          const gain = air * Math.exp(-across * across) * dt;
          vx += dx * gain;
          vy += dy * gain;
          vz += dz * gain;
        }
      }
      const long = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (long > fastest) {
        vx *= fastest / long;
        vy *= fastest / long;
        vz *= fastest / long;
      }
      velocity[i] = vx;
      velocity[i + 1] = vy;
      velocity[i + 2] = vz;
      guess[i] = x + vx * dt;
      guess[i + 1] = y + vy * dt;
      guess[i + 2] = z + vz * dt;
    }
    this.neighbours.sort(particles, used, guess, KERNEL * this.spacing);
    contact?.start(particles);
  }

  /** Neighbours, the corrections, the velocities, and back to the slots. */
  solve(contact: FluidContact | null): void {
    const { particles, neighbours, density, springs, object, fluids, spacing, dt } = this;
    const h = KERNEL * spacing;
    neighbours.find(particles, h);
    contact?.find(particles);
    const rest = this.lattice.density;
    const relaxation = (0.2 * this.lattice.gradients) / rest ** 2;
    // One density iteration, one fewer than on the GPU: the budget of a tick does not hold two.
    density.solve(particles, neighbours, spacing, rest, relaxation, fluids);
    // Springs are made every other substep; both ends stay near each other for longer than that.
    springs.step(particles, neighbours, fluids, spacing, (this.done & 1) === 0);
    object.apply(particles, fluids);
    contact?.apply(particles);
    object.velocity(particles, fluids, dt, (1.2 * spacing) / dt, Math.imul(this.seed + 1, 0x9e3779b1) + this.done);
    contact?.velocity(particles, fluids, dt);
    this.jiggle.step(particles, springs.joined, fluids, dt, this.poke);
    const last = this.substep === this.substeps;
    // The drawn shapes take the flags of the contacts, which finalize removes from the slots but not from here.
    this.finalize.run(particles, neighbours, fluids, spacing, dt, ADDED_SPEED, last);
    if (last) {
      this.output.update(particles, neighbours, this.finalize.spread, this.nozzle?.position ?? null, this.jiggle, fluids);
    }
  }

  /** How full each particle's surroundings are, as a share of the rest density. For the tests. */
  densities(): number[] {
    const { particles, neighbours, spacing } = this;
    const { x, live } = particles;
    const h = KERNEL * spacing;
    const density = new Array<number>(live).fill(1);
    for (let i = 0; i < live; i++) {
      for (let k = neighbours.start[i]!; k < neighbours.start[i + 1]!; k++) {
        const j = neighbours.other[k]!;
        const q = Math.hypot(x[i * 3]! - x[j * 3]!, x[i * 3 + 1]! - x[j * 3 + 1]!, x[i * 3 + 2]! - x[j * 3 + 2]!) / h;
        const w = q < 1 ? (1 - q * q) ** 3 : 0;
        density[i]! += w;
        density[j]! += w;
      }
    }
    return density.map((d) => d / this.lattice.density);
  }

  /** The fluid of each particle in cell order, as an index into FLUID_IDS. */
  kindOf(i: number): number {
    return this.particles.bits[i]! & FLUID_MASK;
  }
}
