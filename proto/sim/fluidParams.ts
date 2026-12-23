// The four fluids as settings (docs/CONTRACTS.md), and the numbers the solver derives from them
// (ARCHITECTURE.md section 1). Every fluid runs the same kernels; only these numbers differ.

export type FluidId = 'ink' | 'water' | 'glue' | 'jelly';

export interface FluidSettings {
  readonly viscosity: number;
  readonly stickiness: number;
  readonly stringiness: number;
  readonly elasticity: number;
  readonly surfaceTension: number;
  readonly density: number;
  /** Used by the prototype's shading only. */
  readonly color: string;
  readonly gloss: number;
  readonly transparency: number;
}

export const FLUIDS: Readonly<Record<FluidId, FluidSettings>> = {
  ink: {
    viscosity: 0.15, stickiness: 0.55, stringiness: 0.25, elasticity: 0, surfaceTension: 0.45, density: 1,
    color: '#5a1fd1', gloss: 0.95, transparency: 0.35,
  },
  water: {
    viscosity: 0.02, stickiness: 0.2, stringiness: 0, elasticity: 0, surfaceTension: 0.6, density: 1,
    color: '#cfe9ff', gloss: 1, transparency: 0.95,
  },
  glue: {
    viscosity: 0.75, stickiness: 0.9, stringiness: 0.9, elasticity: 0.1, surfaceTension: 0.5, density: 1.1,
    color: '#f4efe2', gloss: 0.8, transparency: 0.2,
  },
  jelly: {
    viscosity: 0.4, stickiness: 0.35, stringiness: 0.2, elasticity: 0.85, surfaceTension: 0.7, density: 1.05,
    color: '#ff3b6b', gloss: 0.9, transparency: 0.55,
  },
};

/**
 * Share of the length error that one spring at full elasticity removes per iteration. Stiffness goes
 * with the square root of the setting: glue, at 0.1, has to hold the thread of a falling drop.
 */
const SPRING_FULL = 0.2;

export interface FluidNumbers {
  /** XSPH blend of one substep. */
  readonly xsph: number;
  /** Akinci cohesion, as an acceleration scale. */
  readonly cohesion: number;
  /** Acceleration towards a surface within the contact band. */
  readonly adhesion: number;
  /** Share of the tangential velocity against a surface that one substep removes. */
  readonly friction: number;
  /** Springs are skipped entirely when both settings are low, so water does not pay for them. */
  readonly springs: boolean;
  readonly springStiffness: number;
  /** Share by which a rest length moves to the current length in one substep. */
  readonly springFlow: number;
  /** A spring breaks when it is longer than this multiple of its rest length. */
  readonly springBreak: number;
}

export function fluidNumbers(fluid: FluidSettings, dt: number): FluidNumbers {
  const flowTime = 0.03 * (60 / 0.03) ** fluid.elasticity;
  return {
    xsph: 1 - Math.exp(-(0.5 + 600 * fluid.viscosity ** 3) * dt),
    cohesion: 1.2 * fluid.surfaceTension * 3,
    adhesion: 60 * fluid.stickiness,
    friction: 1 - (1 - 0.95 * fluid.stickiness) ** (dt * 30),
    springs: fluid.stringiness >= 0.05 || fluid.elasticity >= 0.05,
    springStiffness: SPRING_FULL * Math.sqrt(fluid.elasticity),
    springFlow: 1 - Math.exp(-dt / flowTime),
    springBreak: 1.1 + 2.9 * fluid.stringiness,
  };
}
