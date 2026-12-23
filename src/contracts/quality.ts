// file: src/contracts/quality.ts
import type { TierId } from './settings';

export interface TierSpec {
  /** Fabric cells [around, along] for a closed tube (the knot). Multiples of 4. */
  readonly tubeGrid: readonly [number, number];
  /** Fabric cells [around, along] for an open sleeve (every other object). Multiples of 4. */
  readonly sleeveGrid: readonly [number, number];
  readonly maxParticles: number;
  /** Rest distance between particles, in world units. */
  readonly particleSpacing: number;
  readonly substepsPerTick: number;
  readonly fabricIterations: number;
  readonly sdfResolution: number;
  /** Stain, film and moisture map texels per fabric cell, on each axis. */
  readonly texelsPerCell: number;
  readonly maxLooseThreads: number;
  /** Largest device pixel ratio that the renderer uses. */
  readonly maxPixelRatio: number;
  /** Resolution of the fluid passes relative to the main image. */
  readonly fluidScale: number;
}

export const TICK_RATE = 120;
export const MAX_TICKS_PER_FRAME = 3;
export const LOOSE_THREAD_SEGMENTS = 7;

export const TIER_SPECS: Readonly<Record<TierId, TierSpec>> = {
  high: {
    tubeGrid: [64, 512], sleeveGrid: [256, 128], maxParticles: 65536, particleSpacing: 0.0125,
    substepsPerTick: 2, fabricIterations: 3, sdfResolution: 128, texelsPerCell: 8, maxLooseThreads: 512,
    maxPixelRatio: 2, fluidScale: 1,
  },
  medium: {
    tubeGrid: [48, 384], sleeveGrid: [192, 96], maxParticles: 32768, particleSpacing: 0.0155,
    substepsPerTick: 2, fabricIterations: 2, sdfResolution: 96, texelsPerCell: 8, maxLooseThreads: 256,
    maxPixelRatio: 1.5, fluidScale: 0.75,
  },
  low: {
    tubeGrid: [32, 256], sleeveGrid: [128, 64], maxParticles: 12288, particleSpacing: 0.021,
    substepsPerTick: 1, fabricIterations: 2, sdfResolution: 64, texelsPerCell: 8, maxLooseThreads: 128,
    maxPixelRatio: 1, fluidScale: 0.5,
  },
  lite: {
    tubeGrid: [32, 128], sleeveGrid: [64, 64], maxParticles: 4096, particleSpacing: 0.03,
    substepsPerTick: 1, fabricIterations: 1, sdfResolution: 64, texelsPerCell: 4, maxLooseThreads: 0,
    maxPixelRatio: 1, fluidScale: 0.5,
  },
};
