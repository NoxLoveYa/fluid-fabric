// The flight of a stream that lands on a chosen place, and whether the object is in its way. No GPU here.

import type { Vec3 } from '../../contracts/simulation';
import { sampleField, type DistanceField } from '../../geometry/distanceField';

/** One substep at two per tick: the simulation adds gravity before it moves, which this flight does too. */
const STEP = 1 / 240;
/** The stream may touch the object this close to its target. */
const ARRIVED = 0.07;
/** Shortest stride of the walk along the flight. */
const STRIDE = 0.008;

export interface Arc {
  readonly start: Vec3;
  /** Velocity with which the stream leaves. */
  readonly velocity: Vec3;
  /** Gravity as an acceleration. */
  readonly gravity: Vec3;
  /** Seconds from the start to the target. */
  readonly seconds: number;
}

/**
 * Seconds in which a fall of `height` is done that starts at the speed `falling`, or 0 when it never gets that far.
 */
export function secondsFor(height: number, gravity: number, falling: number): number {
  const first = falling + 0.5 * gravity * STEP;
  const root = first + Math.sqrt(first * first + 2 * gravity * height);
  return root > 0 ? (2 * height) / root : 0;
}

/**
 * The flight that ends on `target` after a fall of `height`. It leaves at `speed`, `angle` radians from straight down,
 * and comes from the side `side`, a unit vector across `down`. Null when such a flight does not fall that far.
 */
export function arcTo(
  target: Vec3, down: Vec3, gravity: number, side: Vec3, height: number, speed: number, angle: number,
): Arc | null {
  const falling = speed * Math.cos(angle);
  const across = speed * Math.sin(angle);
  const seconds = secondsFor(height, gravity, falling);
  if (!(seconds > 0)) return null;
  return {
    start: target.map((t, k) => t - down[k]! * height + side[k]! * across * seconds) as unknown as Vec3,
    velocity: down.map((d, k) => d * falling - side[k]! * across) as unknown as Vec3,
    gravity: down.map((d) => d * gravity) as unknown as Vec3,
    seconds,
  };
}

export const placeAt = ({ start, velocity, gravity }: Arc, t: number): Vec3 =>
  start.map((s, k) => s + velocity[k]! * t + 0.5 * gravity[k]! * t * (t + STEP)) as unknown as Vec3;

export const velocityAt = ({ velocity, gravity }: Arc, t: number): Vec3 =>
  velocity.map((v, k) => v + gravity[k]! * t) as unknown as Vec3;

/** True when the flight stays `clearance` away from the object until it is at its target. */
export function isFree(field: DistanceField, arc: Arc, target: Vec3, clearance: number): boolean {
  for (let t = 0; t < arc.seconds;) {
    const p = placeAt(arc, t);
    const distance = sampleField(field, ...p);
    if (Math.hypot(p[0] - target[0], p[1] - target[1], p[2] - target[2]) < ARRIVED) return true;
    if (distance < clearance) return false;
    t += Math.max(STRIDE, distance - clearance) / Math.max(0.1, Math.hypot(...velocityAt(arc, t)));
  }
  return true;
}
