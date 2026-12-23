// Where the pour comes out, from the pointer ray and the object. No GPU here.

import type { PointerSample, Vec3 } from '../../contracts/simulation';
import type { DistanceField } from '../../geometry/distanceField';
import { raycastField } from '../fabric/pointerHit';

/** A pointer on the object pours from this far in front of it, along the ray. */
const STAND_OFF = 0.05;
/** The places on the ray that are tried, on each side of the one nearest to the middle of the scene. */
const TRIES = 20;
const STEP = 0.06;
/** A fall this close to the wanted height is good enough. */
const GOOD_ENOUGH = 0.2;

export interface Place {
  readonly position: Vec3;
  /** Unit vector along which the stream leaves. */
  readonly direction: Vec3;
}

/**
 * Beside the object, the point on the pointer ray from which a fall along `down` meets the object about `height` below:
 * the middle of the nearest stretch of the ray that does, because the far side of the object is out of sight. On the
 * object, a point just in front of it with the stream aimed along the ray, because a fall would miss the pointed place.
 */
export function findNozzle(field: DistanceField, { origin, direction }: PointerSample, down: Vec3, height: number): Place {
  const along = (t: number) => origin.map((o, k) => o + direction[k]! * t) as unknown as Vec3;
  const hit = raycastField(field, origin, direction);
  if (hit !== null) return { position: along(hit - STAND_OFF), direction };

  const middle = Math.max(0, -(origin[0] * direction[0] + origin[1] * direction[1] + origin[2] * direction[2]));
  let best = middle;
  let error = Infinity;
  let first: number | null = null;
  let last = 0;
  for (let i = -TRIES; i <= TRIES; i++) {
    const t = middle + i * STEP;
    if (t < 0) continue;
    const drop = raycastField(field, along(t), down);
    const miss = drop === null ? Infinity : Math.abs(drop - height);
    if (miss <= GOOD_ENOUGH) {
      first ??= t;
      last = t;
    } else if (first !== null) {
      break;
    }
    if (miss < error) {
      error = miss;
      best = t;
    }
  }
  return { position: along(first === null ? best : (first + last) / 2), direction: down };
}
