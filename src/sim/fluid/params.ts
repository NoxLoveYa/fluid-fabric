// The uniform block `Params` of shaders/common.wgsl, filled for one substep. No GPU here.

import { TICK_RATE, type TierSpec } from '../../contracts/quality';
import type { Settings } from '../../contracts/settings';
import type { Vec3 } from '../../contracts/simulation';
import { FABRIC_OFFSET } from '../../geometry/fabric/clearance';
import { HALF_EXTENT } from '../../geometry/distanceField';
import { FLUID_STRIDE, writeFluids } from './fluidParams';

/** Thirteen vectors and the four fluids. */
export const PARAMS_FLOATS = 13 * 4 + 4 * FLUID_STRIDE;
export const PARAMS_BYTES = PARAMS_FLOATS * 4;
/** Speed in units/s that the corrections of one substep may add to a particle at a surface. */
const ADDED_SPEED = 0.02;

/** A cone of air: the eye of the pointer, its ray, the radius at the eye and the acceleration on the axis. */
export interface Blow {
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly radius: number;
  readonly strength: number;
}

/** A capsule along the pointer ray that removes what is inside it, sweeping from the ray of the last tick. */
export interface Wipe {
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** The ray when the last tick ran; without it the brush stands. */
  readonly from?: Vec3;
  readonly radius: number;
  /** Farthest distance along the ray. */
  readonly reach: number;
}

/** A held poke, as the fluid feels it: the pointer ray, the radius of the finger and how deep it goes. */
export interface Poke {
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly radius: number;
  /** Farthest distance along the ray. */
  readonly reach: number;
  readonly depth: number;
}

export interface SubstepParams {
  /** Seconds of this substep. */
  readonly dt: number;
  readonly gravity: Vec3;
  /** Slots that hold particles, dead or alive, from the start of the ring. */
  readonly slots: number;
  /** Size of the ring of slots: the particle budget. */
  readonly ring: number;
  readonly seed: number;
  readonly blow: Blow | null;
  readonly wipe: Wipe | null;
  readonly poke?: Poke | null;
}

/** Distance of a place from the brush: from the ray next to it, on the way from `from` to `direction`. */
export function wipeDistance({ origin, direction, from = direction, reach }: Wipe, x: number, y: number, z: number): number {
  const ax = x - origin[0], ay = y - origin[1], az = z - origin[2];
  const mx = direction[0] - from[0], my = direction[1] - from[1], mz = direction[2] - from[2];
  const far = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
  const s = Math.min(1, Math.max(0,
    ((ax / far - from[0]) * mx + (ay / far - from[1]) * my + (az / far - from[2]) * mz) / (mx * mx + my * my + mz * mz || 1)));
  let dx = from[0] + mx * s, dy = from[1] + my * s, dz = from[2] + mz * s;
  const unit = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  dx /= unit;
  dy /= unit;
  dz /= unit;
  const along = Math.min(reach, Math.max(0, ax * dx + ay * dy + az * dz));
  const bx = ax - dx * along, by = ay - dy * along, bz = az - dz * along;
  return Math.sqrt(bx * bx + by * by + bz * bz);
}

/** Poly6 sum and squared spiky gradients of a particle in a cubic lattice at rest spacing, kernel radius 2.2. */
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
        if (q > 0) gradients += ((9.142857 * (1 - q) ** 2) / h) ** 2;
      }
    }
  }
  return { density, gradients };
}

/** The substep of a frame: a tick has a fixed number of substeps, and slow motion shortens them. */
export const substepSeconds = (timeScale: number, substeps: number) => timeScale / TICK_RATE / substeps;

/** Writes the block into `out` from float `at` on. */
export function writeParams(
  out: ArrayBuffer, at: number, tier: TierSpec, settings: Readonly<Settings>, step: SubstepParams,
): void {
  const floats = new Float32Array(out, at * 4, PARAMS_FLOATS);
  const words = new Uint32Array(out, at * 4, PARAMS_FLOATS);
  const spacing = tier.particleSpacing;
  const { density, gradients } = latticeSums(spacing);
  const { dt, blow, wipe, poke } = step;

  floats.set([spacing, 2.2 * spacing, Math.min(0.5 * spacing, 0.5 * FABRIC_OFFSET), density], 0);
  floats.set([dt, (1.2 * spacing) / dt, (0.2 * gradients) / density ** 2, ADDED_SPEED], 4);
  floats.set([...step.gravity, 2 * spacing], 8);
  floats.set([-HALF_EXTENT, -HALF_EXTENT, -HALF_EXTENT, 2 * HALF_EXTENT], 12);
  words.set([step.slots, tier.maxParticles, step.seed >>> 0, step.ring], 16);
  floats.set(blow ? [...blow.origin, blow.radius, ...blow.direction, blow.strength] : [0, 0, 0, 0, 0, 1, 0, 0], 20);
  floats.set(wipe ? [...wipe.origin, wipe.radius, ...wipe.direction, wipe.reach] : [0, 0, 0, 0, 0, 1, 0, 0], 28);
  writeFluids(floats, 36, settings, dt, spacing);
  floats.set(wipe?.from ?? wipe?.direction ?? [0, 0, 1], PARAMS_FLOATS - 16);
  floats.set(poke ? [...poke.origin, poke.radius, ...poke.direction, poke.reach, poke.depth] : [0, 0, 0, 0, 0, 1, 0, 0, 0], PARAMS_FLOATS - 12);
}
