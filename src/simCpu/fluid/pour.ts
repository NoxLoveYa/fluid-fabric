// The stream of the held pour pointer, aimed as the GPU simulation aims it (src/sim/index.ts).

import { FLUID_IDS, type Settings } from '../../contracts/settings';
import type { PointerSample, Vec3 } from '../../contracts/simulation';
import type { DistanceField } from '../../geometry/distanceField';
import type { Poke, Wipe } from '../../sim/fluid/params';
import type { Stream } from '../../sim/fluid/emission';
import { PourAim } from '../../sim/fluid/nozzle';
import { FluidPointers } from '../../sim/fluid/pointers';

export class PourPointer {
  private readonly pointers = new FluidPointers();
  private readonly aim = new PourAim();

  handle(samples: readonly PointerSample[]): void {
    this.pointers.handle(samples);
  }

  clear(): void {
    this.pointers.clear();
    this.aim.reset();
  }

  brush(field: DistanceField, radius: number, ticks: number): Wipe | null {
    return this.pointers.brush(field, radius, ticks);
  }

  poke(field: DistanceField, radius: number, strength: number): Poke | null {
    return this.pointers.poke(field, radius, strength);
  }

  stream(
    field: DistanceField, settings: Readonly<Settings>, gravity: Vec3, seconds: number,
  ): Stream | null {
    const sample = this.pointers.of('pour');
    if (!sample) {
      this.aim.reset();
      return null;
    }
    const length = Math.hypot(...gravity);
    const down = (length > 0 ? gravity.map((g) => g / length) : [0, -1, 0]) as unknown as Vec3;
    const fluid = settings['pour.fluid'];
    const radius = settings['pour.radius'];
    const place = this.aim.follow(field, sample, {
      down, gravity: length, height: settings['pour.height'], speed: settings['pour.speed'], radius,
    }, seconds);
    return { ...place, fluid, kind: FLUID_IDS.indexOf(fluid), radius };
  }
}
