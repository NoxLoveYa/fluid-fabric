// The uniform block `Maps` of common.wgsl, and the constants of soaking, spreading and drying. No GPU here.

import { TICK_RATE, type TierSpec } from '../../../contracts/quality';
import { FLUID_IDS, type FabricType, type Settings } from '../../../contracts/settings';
import type { Vec3 } from '../../../contracts/simulation';
import { fluidNumbers } from '../../fluid/fluidParams';
import type { Wipe } from '../../fluid/params';

/** Nine vectors and two for each fluid. */
export const MAPS_BYTES = (9 + 2 * 4) * 16;
/** A resting particle gives up mass every this many ticks, in pieces that half floats can still add up. */
export const SOAK_TICKS = 8;
/** The maps are spread and dried in this many stripes of rows, one of them each tick. */
export const STRIPES = 4;

/** Share of its mass per second that a particle leaves on the fabric it rests on. */
const SOAKS: Readonly<Record<FabricType, number>> = { nylon: 0.14, fishnet: 0.07, lace: 0.18, knit: 0.3, latex: 0.08 };
/** Film thickness per second, in world units, that the fibres take in. Latex takes none. */
const ABSORBS: Readonly<Record<FabricType, number>> = { nylon: 0.0005, fishnet: 0.0004, lace: 0.0008, knit: 0.0014, latex: 0 };
/** How fast moisture creeps along the fibres, as a share of one neighbour difference in one update. */
const WICKS: Readonly<Record<FabricType, number>> = { nylon: 0.11, fishnet: 0.07, lace: 0.09, knit: 0.14, latex: 0 };

/** sRGB hex colour in linear light, the space of the maps and of the renderer. */
export function linearColor(hex: string): readonly [number, number, number] {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

export interface MapsGrid {
  readonly cells: readonly [number, number];
  readonly closedV: boolean;
  readonly uvWorldSize: readonly [number, number];
}

export interface MapsTick {
  /** Seconds of one tick, shortened by slow motion. */
  readonly dt: number;
  readonly gravity: Vec3;
  /** Particle slots of the fluid. */
  readonly slots: number;
  /** Ticks since the start, for the phases and the random numbers. */
  readonly tick: number;
  readonly wipe: Wipe | null;
}

/** Writes the block into `out` from byte `at` on. */
export function writeMaps(
  out: ArrayBuffer, at: number, grid: MapsGrid, tier: TierSpec, settings: Readonly<Settings>, step: MapsTick,
): void {
  const floats = new Float32Array(out, at, MAPS_BYTES / 4);
  const words = new Uint32Array(out, at, MAPS_BYTES / 4);
  const [around, along] = grid.cells;
  const texels = tier.texelsPerCell;
  const width = around * texels;
  const height = along * texels;
  const spacing = tier.particleSpacing;
  const type = settings['fabric.type'];
  const { dt, gravity, wipe } = step;
  const length = Math.hypot(...gravity);

  words.set([width, height, texels, grid.closedV ? 1 : 0], 0);
  // Size of one texel on the fabric at rest, the volume of a whole particle, and the radius that it wets.
  floats.set([grid.uvWorldSize[0] / width, grid.uvWorldSize[1] / height, spacing ** 3, 1.3 * spacing], 4);
  floats.set([dt, dt * STRIPES, 1 - Math.exp(-SOAKS[type] * SOAK_TICKS * dt), Math.min(0.5 * spacing, 0.015)], 8);
  floats.set(length > 0 ? [gravity[0] / length, gravity[1] / length, gravity[2] / length, 1] : [0, -1, 0, 0], 12);
  words.set([step.slots, step.tick >>> 0, step.tick % STRIPES, FLUID_IDS.indexOf(settings['pour.fluid'])], 16);
  floats.set([ABSORBS[type], WICKS[type], type === 'latex' ? 1 : 0, type === 'fishnet' ? 1 : 0], 20);
  floats.set(wipe ? [...wipe.origin, wipe.radius, ...wipe.direction, wipe.reach] : [0, 0, 0, 0, 0, 0, 1, 0], 24);
  floats.set(wipe?.from ?? wipe?.direction ?? [0, 0, 1], MAPS_BYTES / 4 - 4);
  FLUID_IDS.forEach((id, i) => {
    floats.set([
      ...linearColor(settings[`fluid.${id}.color`]), settings[`fluid.${id}.stainStrength`],
      settings[`fluid.${id}.dryingSpeed`], settings[`fluid.${id}.viscosity`], settings[`fluid.${id}.gloss`],
      fluidNumbers(settings, id, 1 / TICK_RATE).splash,
    ], 32 + i * 8);
  });
}
