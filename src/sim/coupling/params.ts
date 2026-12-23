// The uniform block `Coupling` of common.wgsl, and the constants of the contact with the fabric. No GPU here.

import type { TierSpec } from '../../contracts/quality';
import { FABRIC_TYPES, FLUID_IDS, type FabricType, type Settings } from '../../contracts/settings';
import { FINENESS, weaveCells } from '../../contracts/weave';
import { FABRIC_OFFSET } from '../../geometry/fabric/clearance';
import type { FabricGrid } from '../../geometry/fabricGrid';
import { fluidNumbers } from '../fluid/fluidParams';

/** Five vectors, two for each fluid, and one more for each at the end. */
export const COUPLING_BYTES = (5 + 3 * 4) * 16;
/** Particle mass over fabric vertex mass at density 1. */
const MASS_RATIO = 0.5;
/** A particle goes through an opening that leaves this many contact radii around its centre, more with tension. */
const PASS_SCALE = 2;
/** Share of the way out that the film in an opening pushes: this much, and more with surface tension. */
const FILM = [0.03, 0.15] as const;
/** Share of its sliding that a fluid of full stickiness loses in a substep on a surface that moves fast. */
const GRIP = 1.6;
/** A surface faster than this shears the fluid off instead: this many units/s, and more with stickiness. */
const SHEAR_OFF = [2, 3] as const;
/** How often per second a film breaks by itself: this often without surface tension, a quarter as often with full. */
const FILM_BREAKS = 1.5;
/**
 * A firm lump does not run through an opening: its film pushes this much more at full firmness, hardly ever breaks by
 * itself, and a particle has to bulge this many contact radii further to get through.
 */
const FIRM_FILM = 0.3;
const FIRM_DEPTH = 5;
/** How often per second a particle soaks through a fine weave at an open spot. */
const SEEPS: Readonly<Record<FabricType, number>> = { nylon: 0.02, fishnet: 0, lace: 0.35, knit: 0.08, latex: 0 };

export function contactRadius(spacing: number): number {
  return Math.min(0.5 * spacing, 0.5 * FABRIC_OFFSET);
}

/** How far from the fabric a particle remembers its side. */
export function sideReach(spacing: number): number {
  return Math.max(0.045, 3.6 * spacing);
}

export function writeCoupling(
  grid: Pick<FabricGrid, 'cells' | 'rows' | 'closedV' | 'uvWorldSize'>, tier: TierSpec, settings: Readonly<Settings>,
  dt: number, inner: number,
): ArrayBuffer {
  const data = new ArrayBuffer(COUPLING_BYTES);
  const floats = new Float32Array(data);
  const words = new Uint32Array(data);
  const spacing = tier.particleSpacing;
  const radius = contactRadius(spacing);
  const reach = sideReach(spacing);
  const type = settings['fabric.type'];
  const perSubstep = (rate: number) => 1 - Math.exp(-rate * dt);
  const netSize = settings['fabric.netSize'];

  words.set([grid.cells[0], grid.rows, grid.closedV ? 1 : 0, grid.cells[1]], 0);
  floats.set([radius, 2 * spacing, reach, reach + 0.005], 4);
  floats.set([dt, inner, perSubstep(SEEPS[type]), 0], 8);
  floats.set([...weaveCells(grid.uvWorldSize, netSize), netSize, settings['fabric.threadThickness']], 12);
  floats.set([FINENESS[type], type === 'latex' ? 1 : 0, FABRIC_TYPES.indexOf(type), 0], 16);
  FLUID_IDS.forEach((id, i) => {
    const fluid = fluidNumbers(settings, id, dt);
    const tension = settings[`fluid.${id}.surfaceTension`];
    const stickiness = settings[`fluid.${id}.stickiness`];
    floats.set([
      fluid.netAdhesion, fluid.friction, PASS_SCALE * radius * (1 + tension), MASS_RATIO * fluid.density,
      FILM[0] + FILM[1] * tension + FIRM_FILM * fluid.firm, perSubstep(FILM_BREAKS * (1 - 0.75 * tension) * (1 - fluid.firm) ** 3),
      Math.max(fluid.friction, Math.min(1, GRIP * stickiness)), SHEAR_OFF[0] + SHEAR_OFF[1] * stickiness,
    ], 20 + i * 8);
    floats.set([fluid.hold, FIRM_DEPTH * fluid.firm ** 2, 0, 0], 52 + i * 4);
  });
  return data;
}
