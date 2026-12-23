// The settings of a fluid as the numbers that the kernels run on (docs/SIMULATION.md, "One solver, four fluids").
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
/** Below this stringiness a fluid makes no thread: ink, at 0.25, stays as it is. */
const THREAD_FROM = 0.25;
/** Seconds that a thread lasts, and how deep it may let a drop sink, at a stringiness of 0.9. */
const THREAD_LIFE = 1.7;
const THREAD_DEPTH = 1.5;
/** No thread gets deeper, so that it breaks before its drop leaves the scene. */
const THREAD_DEEPEST = 1.55;
/**
 * Above this elasticity a fluid is firm, and behaves as one lump (jelly). Below it, as ink, water and glue are, the
 * rules for firm fluids change nothing.
 */
const FIRM_FROM = 0.2;
/**
 * Friction on velocity alone lets a hanging lump drag what touches the surface along by position, and slide off. So a
 * firm lump also takes back a share of its sliding: this much dry, this much more with stickiness.
 */
const HOLD_DRY = 0.6;
const HOLD_STICKY = 1;
const HOLD_MOST = 0.95;
/**
 * A firm lump peels off the net, or rolls down it, as a whole. So its touching particles are pulled this much harder
 * on top, up to a pull that the contact still settles calmly.
 */
const FIRM_GRIP = 400;
const FIRM_ADHESION_MOST = 300;
/**
 * The same against the object, but only for what has touched the net on it: where the lump lies on a steep side, the
 * net alone lets its foot slide off. A ball on a bare object would be flattened by it, and gets none.
 */
const FIRM_OBJECT_GRIP = 120;
/** A lump quivers this often per second at no firmness, this much more at full, and loses its swing at this ratio. */
const WOBBLE_HZ = [3, 2] as const;
const WOBBLE_DAMPING = [0.2, 0.17] as const;
/** Stickiness at which the extra hold and pull of a firm fluid are half there; both still rise up to 1. */
const HOLD_HALF = 0.15;
const GRIP_HALF = 0.1;

export interface FluidNumbers {
  /** XSPH blend of one substep. */
  readonly xsph: number;
  /** Akinci cohesion, as an acceleration scale. */
  readonly cohesion: number;
  /** Acceleration towards a surface within the adhesion band. */
  readonly adhesion: number;
  /** The same towards the net, which holds a firm fluid harder. */
  readonly netAdhesion: number;
  /** Added towards the object for a particle of a firm fluid that has touched the net. */
  readonly objectGrip: number;
  /** The spring and the damping, both per unit of the follower that shows the quiver of a firm fluid. */
  readonly wobbleStiffness: number;
  readonly wobbleDamping: number;
  /** How much of the follower's lag is drawn; above 1 it is exaggerated. */
  readonly wobbleGain: number;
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
  /** Seconds that a thread of this fluid lasts before it breaks, 0 without threads. */
  readonly threadLife: number;
  /** Depth under its anchor at which a thread breaks at the latest. */
  readonly threadDepth: number;
  /** Share of its sliding over a surface that an elastic fluid takes back in each correction: static friction. */
  readonly hold: number;
  /** 0 for a fluid that runs, up to 1 for a firm one. */
  readonly firm: number;
}

export function fluidNumbers(settings: Readonly<Settings>, fluid: FluidId, dt: number): FluidNumbers {
  const of = (key: 'viscosity' | 'stickiness' | 'stringiness' | 'elasticity' | 'surfaceTension' | 'density') =>
    settings[`fluid.${fluid}.${key}`];
  const [viscosity, stickiness, stringiness, elasticity] =
    [of('viscosity'), of('stickiness'), of('stringiness'), of('elasticity')];
  const flowTime = 0.03 * (60 / 0.03) ** elasticity;
  // An elastic fluid tears instead.
  const thread = Math.max(0, stringiness - THREAD_FROM) / (0.9 - THREAD_FROM) * (1 - elasticity ** 2) ** 3;
  const firm = (Math.max(0, elasticity - FIRM_FROM) / (1 - FIRM_FROM)) ** 2;
  const held = stickiness / (stickiness + HOLD_HALF);
  const gripped = stickiness / (stickiness + GRIP_HALF);
  const swing = 2 * Math.PI * (WOBBLE_HZ[0] + WOBBLE_HZ[1] * firm);
  return {
    xsph: 1 - Math.exp(-(4 + 600 * viscosity ** 3) * dt),
    cohesion: 3.6 * of('surfaceTension'),
    adhesion: 60 * stickiness,
    netAdhesion: Math.min(FIRM_ADHESION_MOST, 60 * stickiness + FIRM_GRIP * firm * gripped),
    objectGrip: FIRM_OBJECT_GRIP * firm * gripped,
    wobbleStiffness: swing * swing,
    wobbleDamping: 2 * (WOBBLE_DAMPING[0] - WOBBLE_DAMPING[1] * firm) * swing,
    wobbleGain: Math.min(1.5, 2.2 * firm),
    // An elastic lump has to hold on where it lands: its springs carry all of it, the surface drags only its underside.
    friction: 1 - (1 - 0.95 * stickiness) ** (dt * 30) * (1 - elasticity ** 2),
    springs: stringiness >= 0.05 || elasticity >= 0.05,
    springStiffness: SPRING_FULL * elasticity ** 0.75,
    stringStiffness: STRING_FULL * stringiness ** 2,
    springFlow: 1 - Math.exp(-dt / flowTime),
    springBreak: 1.1 + 2.9 * stringiness + elasticity,
    density: of('density'),
    splash: SPLASH_FULL * Math.max(0, 1 - 5 * viscosity) * (1 - stringiness),
    threadLife: thread > 0.05 ? THREAD_LIFE * Math.sqrt(thread) : 0,
    threadDepth: Math.min(THREAD_DEEPEST, THREAD_DEPTH * thread),
    hold: Math.min(HOLD_MOST, firm * (HOLD_DRY + HOLD_STICKY * held)),
    firm,
  };
}

export const FLUID_STRIDE = 20;

/** The `Fluid` structs of shaders/common.wgsl, one for each of FLUID_IDS. */
export function writeFluids(out: Float32Array, at: number, settings: Readonly<Settings>, dt: number, spacing: number): void {
  FLUID_IDS.forEach((id, i) => {
    const n = fluidNumbers(settings, id, dt);
    out.set([
      n.xsph, n.cohesion, n.adhesion, n.friction,
      n.springStiffness, n.stringStiffness, n.springFlow, n.springBreak,
      n.density, n.springs ? 1 : 0, 2.2 * spacing, n.splash,
      n.threadLife, n.threadDepth, n.hold, n.firm,
      n.objectGrip, n.wobbleStiffness, n.wobbleDamping, n.wobbleGain,
    ], at + i * FLUID_STRIDE);
  });
}
