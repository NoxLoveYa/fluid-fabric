// Physical constants of the solver, derived from the tier and the settings.

import { FABRIC_DEFAULTS, GRAVITY, TICK_RATE, TIERS, type SceneConfig } from '../config';
import { FABRIC_OFFSET, cellCounts, type FabricGrid } from '../geometry/fabricGrid';
import { SDF_MIN, SDF_SIZE } from '../geometry/knot';
import { weaveCells } from '../geometry/weave';
import { fluidNumbers, FLUIDS } from './fluidParams';

export const TRAY = { min: [-0.6, -1.02, -0.3], max: [0.6, 1.6, 0.3] } as const;
export const DEATH_Y = -1.8;
/** Particle mass over fabric vertex mass at density 1. */
const MASS_RATIO = 0.5;
// Tuned for gate G3 (ARCHITECTURE.md section 6): at 1 the 0.085 net let 93% reach the object, at 2 it lets 78%.
const PASS_SCALE = 2;
/** Structural compliance over dt squared at an inner step of 1/720 s, from the stretch setting. */
const COMPLIANCE = 0.5 + 2 * FABRIC_DEFAULTS.stretch;
const ANCHOR_FREQUENCY = 10;
/** Speed in units/s that the corrections of one substep may add to a particle. */
const ADDED_SPEED = 0.04;

export interface SimParams {
  readonly spacing: number;
  readonly substeps: number;
  readonly iterations: number;
  readonly densityIterations: number;
  readonly dtSub: number;
  readonly restDensity: number;
  readonly fabricCell: number;
  readonly springs: boolean;
  /** Springs without stiffness only draw strings, and need no correction passes. */
  readonly springSolve: boolean;
  /** Contents of the Sim uniform in wgsl/common.wgsl. */
  readonly uniform: ArrayBuffer;
}

/** Poly6 sum and squared spiky gradients of a particle in a cubic lattice at rest spacing. */
export function latticeSums(spacing: number): { density: number; gradients: number } {
  const h = 2.2 * spacing;
  let density = 0;
  let gradients = 0;
  for (let x = -2; x <= 2; x++) {
    for (let y = -2; y <= 2; y++) {
      for (let z = -2; z <= 2; z++) {
        const q = Math.hypot(x, y, z) / 2.2;
        if (q >= 1) continue;
        density += (1 - q * q) ** 3;
        if (q > 0) gradients += ((9.14 * (1 - q) ** 2) / h) ** 2;
      }
    }
  }
  return { density, gradients };
}

export function simParams(config: SceneConfig, grid: FabricGrid): SimParams {
  const tier = TIERS[config.tier];
  const spacing = tier.particleSpacing;
  const substeps = config.substeps ?? tier.substepsPerTick;
  const iterations = tier.fabricIterations;
  const clamp = config.speedClamp ?? 1.2;
  const dtSub = 1 / TICK_RATE / substeps;
  const dtInner = dtSub / iterations;
  const radius = 0.5 * spacing;
  const assignRadius = Math.max(0.045, 3.6 * spacing);
  const fabricCell = assignRadius + 0.005;
  const { density, gradients } = latticeSums(spacing);
  const alpha = (COMPLIANCE * (1 / 720) ** 2) / dtInner ** 2;
  const netCells = weaveCells(grid.uvWorldSize, config.netSize);
  const anchor = (ANCHOR_FREQUENCY * dtInner) ** 2;

  const fluid = FLUIDS[config.fluid ?? 'ink'];
  const numbers = fluidNumbers(fluid, dtSub);

  const uniform = new ArrayBuffer(13 * 16);
  const floats = new Float32Array(uniform);
  const words = new Uint32Array(uniform);
  floats.set([spacing, 2.2 * spacing, radius, Math.min(radius, 0.5 * FABRIC_OFFSET)], 0);
  floats.set([dtSub, dtInner, GRAVITY, clamp * spacing], 4);
  floats.set([density, (0.2 * gradients) / density ** 2, MASS_RATIO * fluid.density, PASS_SCALE * radius * (1 + fluid.surfaceTension)], 8);
  floats.set([numbers.xsph, numbers.cohesion, numbers.adhesion, numbers.friction], 12);
  floats.set([numbers.springStiffness, numbers.springFlow, numbers.springBreak, config.addedSpeed ?? ADDED_SPEED], 16);
  floats.set([(clamp * spacing) / iterations, Math.exp(-3 * dtInner), anchor / (1 + anchor), FABRIC_OFFSET], 20);
  floats.set([alpha, 2 * alpha, 30 * alpha, assignRadius], 24);
  floats.set([netCells[0], netCells[1], config.netSize, FABRIC_DEFAULTS.threadThickness], 28);
  words.set([grid.nu, grid.nv, grid.wrap ? 1 : 0, config.fabric === 'latex' ? 1 : 0], 32);
  words.set([tier.maxParticles, iterations, config.tray ? 1 : 0, 0], 36);
  floats.set([...TRAY.min, fabricCell], 40);
  floats.set([...TRAY.max, DEATH_Y], 44);
  floats.set([SDF_MIN, SDF_MIN, SDF_MIN, SDF_SIZE], 48);

  if (cellCounts(grid).some((n) => n < 1)) throw new Error('empty fabric');
  return {
    spacing, substeps, iterations,
    densityIterations: config.densityIterations ?? 2,
    dtSub, restDensity: density, fabricCell, uniform,
    springs: numbers.springs, springSolve: numbers.springs && numbers.springStiffness > 0,
  };
}
