// What the fluid leaves behind: the maps of the fabric and the film of the object, over the ticks of a scene.

import { TICK_RATE, type TierSpec } from '../../contracts/quality';
import type { Settings } from '../../contracts/settings';
import type { Vec3 } from '../../contracts/simulation';
import type { FabricGrid } from '../../geometry/fabricGrid';
import type { DistanceField } from '../../geometry/distanceField';
import type { Wipe } from '../../sim/fluid/params';
import type { FabricSolver } from '../fabric/solver';
import type { Particles } from '../fluid/particles';
import { CpuMaps } from './maps/maps';
import { Spread } from './maps/spread';
import { type Contacts, transfer } from './maps/transfer';
import { weigh } from './maps/weight';
import { type MapArrays, MapWriter } from './maps/write';
import { ObjectFilm } from './objectFilm';

export class Traces {
  readonly maps: CpuMaps;
  readonly film: ObjectFilm;
  private readonly spread: Spread;
  private readonly writer = new MapWriter();
  private ticks = 0;
  private dt = 0;

  constructor(fabric: FabricSolver, grid: FabricGrid, field: DistanceField, tier: TierSpec) {
    this.maps = new CpuMaps(fabric, grid, tier);
    this.spread = new Spread(this.maps, grid);
    // The radius that a particle wets is a little more than its spacing.
    this.film = new ObjectFilm(field, 1.3 * tier.particleSpacing);
  }

  /** Once per frame, before its ticks. */
  plan(settings: Readonly<Settings>, gravity: Vec3, timeScale: number): void {
    this.dt = timeScale / TICK_RATE;
    this.maps.plan(settings, gravity, this.dt);
    this.film.plan(settings);
  }

  /** After the substeps of a tick: what the particles leave, and what becomes of it. */
  tick(particles: Particles | null, contacts: Contacts, wipe: Wipe | null): void {
    this.ticks++;
    if (wipe) {
      this.maps.wipe(wipe);
      this.film.wipe(wipe);
    }
    if (particles) {
      transfer(this.maps, contacts, particles, this.ticks);
      this.film.tick(particles, this.dt);
    } else this.film.dryOnly(this.dt);
    if (this.maps.used) this.spread.tick(this.dt);
  }

  /** Once per frame, after its ticks and the tearing. */
  settle(): void {
    if (!this.maps.used) return;
    this.maps.dropTorn();
    weigh(this.maps);
  }

  clear(): void {
    this.maps.clear();
    this.film.clear();
    this.maps.fabric.weight.fill(0);
  }

  /** Whether a map or the film has not been written since it changed. One is written in a frame. */
  get pending(): boolean {
    return this.film.changed || this.maps.changed.some((row) => row !== 0);
  }

  /** Returns which map was written, as MapWriter.write does. */
  write(out: MapArrays): number {
    return this.writer.write(this.maps, this.film, out);
  }
}
