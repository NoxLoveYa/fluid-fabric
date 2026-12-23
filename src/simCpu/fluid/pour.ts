// The stream of the held pour pointer, aimed as the GPU simulation aims it (src/sim/index.ts).

import { FLUID_IDS, type Settings } from '../../contracts/settings';
import type { PointerSample, Vec3 } from '../../contracts/simulation';
import { HALF_EXTENT, type DistanceField } from '../../geometry/distanceField';
import { raycastField } from '../../sim/fabric/pointerHit';
import type { Wipe } from '../../sim/fluid/params';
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

  /** The brush of a held wipe pointer: along its ray up to just behind the object, or through the whole scene. */
  brush(field: DistanceField, radius: number): Wipe | null {
    const sample = this.pointers.of('wipe');
    if (!sample) return null;
    const { origin, direction } = sample;
    const hit = raycastField(field, origin, direction);
    return { origin, direction, radius, reach: (hit ?? Math.hypot(...origin) + HALF_EXTENT) + radius };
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
