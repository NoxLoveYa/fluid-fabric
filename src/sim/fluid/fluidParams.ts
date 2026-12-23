// The settings of a fluid as the numbers that the kernels run on (docs/ARCHITECTURE.md, "One solver, four fluids").
// Every fluid runs the same kernels; only these numbers differ. No GPU here.

import { FLUID_IDS, type FluidId, type Settings } from '../../contracts/settings';

/**
 * Share of the length error that one spring at full elasticity removes per iteration. Stiffness goes below
 * proportion with the setting: glue, at 0.1, has to hold the thread of a falling drop, and jelly its shape.
 */
const SPRING_FULL = 0.35;
/** The same for the pull-only share of full stringiness, which holds a thread without making it bounce. */
const STRING_FULL = 0.06;
/** Chance that a particle of the thinnest fluid is thrown off as a speck when it hits hard. */
const SPLASH_FULL = 0.12;

export interface FluidNumbers {
  /** XSPH blend of one substep. */
  readonly xsph: number;
  /** Akinci cohesion, as an acceleration scale. */
  readonly cohesion: number;
  /** Acceleration towards a surface within the adhesion band. */
  readonly adhesion: number;
  /** Share of the tangential velocity against a surface that one substep removes. */
  readonly friction: number;
  /** Springs are skipped entirely when both settings are low, so water does not pay for them. */
  readonly springs: boolean;
  /** Stiffness of a spring that pushes and pulls, from the elasticity. */
  readonly springStiffness: number;
  /** Stiffness of a stretched spring at least, from the stringiness. */
  readonly stringStiffness: number;
  /** Share by which a rest length moves to the current length in one substep. */
  readonly springFlow: number;
  /** A spring breaks when it is longer than this multiple of its rest length. */
  readonly springBreak: number;
  readonly density: number;
  readonly splash: number;
}

export function fluidNumbers(settings: Readonly<Settings>, fluid: FluidId, dt: number): FluidNumbers {
  const of = (key: 'viscosity' | 'stickiness' | 'stringiness' | 'elasticity' | 'surfaceTension' | 'density') =>
    settings[`fluid.${fluid}.${key}`];
  const [viscosity, stickiness, stringiness, elasticity] =
    [of('viscosity'), of('stickiness'), of('stringiness'), of('elasticity')];
  const flowTime = 0.03 * (60 / 0.03) ** elasticity;
  return {
    xsph: 1 - Math.exp(-(4 + 600 * viscosity ** 3) * dt),
    cohesion: 3.6 * of('surfaceTension'),
    adhesion: 60 * stickiness,
    // An elastic lump has to hold on where it lands: its springs carry all of it, the surface drags only its underside.
    friction: 1 - (1 - 0.95 * stickiness) ** (dt * 30) * (1 - elasticity ** 2),
    springs: stringiness >= 0.05 || elasticity >= 0.05,
    springStiffness: SPRING_FULL * elasticity ** 0.75,
    stringStiffness: STRING_FULL * stringiness ** 2,
    springFlow: 1 - Math.exp(-dt / flowTime),
    springBreak: 1.1 + 2.9 * stringiness + elasticity,
    density: of('density'),
    splash: SPLASH_FULL * Math.max(0, 1 - 5 * viscosity) * (1 - stringiness),
  };
}

export const FLUID_STRIDE = 12;

/** The `Fluid` structs of shaders/common.wgsl, one for each of FLUID_IDS. */
export function writeFluids(out: Float32Array, at: number, settings: Readonly<Settings>, dt: number, spacing: number): void {
  FLUID_IDS.forEach((id, i) => {
    const n = fluidNumbers(settings, id, dt);
    out.set([
      n.xsph, n.cohesion, n.adhesion, n.friction,
      n.springStiffness, n.stringStiffness, n.springFlow, n.springBreak,
      n.density, n.springs ? 1 : 0, 2.2 * spacing, n.splash,
    ], at + i * FLUID_STRIDE);
  });
}
