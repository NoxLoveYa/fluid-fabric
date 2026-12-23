// Scene configuration of the prototype. Tier numbers repeat TIER_SPECS in docs/CONTRACTS.md.

import type { FluidId } from './sim/fluidParams';

export type TierId = 'high' | 'medium';
export type FabricKind = 'latex' | 'fishnet';
/** knot: the torus knot in its tube of fabric. patch: a flat stretched span with fixed edges. */
export type SceneKind = 'knot' | 'patch';

export interface TierSpec {
  readonly tubeGrid: readonly [number, number];
  readonly maxParticles: number;
  readonly particleSpacing: number;
  readonly substepsPerTick: number;
  readonly fabricIterations: number;
  readonly sdfResolution: number;
}

export const TIERS: Readonly<Record<TierId, TierSpec>> = {
  high: { tubeGrid: [64, 512], maxParticles: 65536, particleSpacing: 0.0125, substepsPerTick: 2, fabricIterations: 3, sdfResolution: 128 },
  medium: { tubeGrid: [48, 384], maxParticles: 32768, particleSpacing: 0.0155, substepsPerTick: 2, fabricIterations: 2, sdfResolution: 96 },
};

export const TICK_RATE = 120;
export const TICKS_PER_FRAME = 2;

/** Default fabric settings from docs/CONTRACTS.md. */
export const FABRIC_DEFAULTS = { netSize: 0.085, threadThickness: 0.11, stretch: 0.6 };
export const GRAVITY = 9.8;

export interface SceneConfig {
  readonly tier: TierId;
  readonly scene: SceneKind;
  readonly fabric: FabricKind;
  readonly netSize: number;
  /** Ink when left out. */
  readonly fluid?: FluidId;
  /** Speed that the corrections of one substep may add; for comparisons. */
  readonly addedSpeed?: number;
  /** A floor and walls under the knot, so that particles stay alive instead of falling out of the scene. */
  readonly tray?: boolean;
  /** Overrides for the gate fallbacks in ARCHITECTURE.md section 6. */
  readonly speedClamp?: number;
  readonly substeps?: number;
  readonly densityIterations?: number;
}
