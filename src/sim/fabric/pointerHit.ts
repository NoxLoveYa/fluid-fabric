// What is under the pointer: the fabric, the object behind it, or nothing.

import { HALF_EXTENT, sampleField, type DistanceField } from '../../geometry/distanceField';
import type { PointerHit, Vec3 } from '../../contracts/simulation';
import type { FabricHit, PickRay } from './picking';

export function pointerHit(pointerId: number, ray: PickRay, fabric: FabricHit | null, field: DistanceField): PointerHit {
  const { origin, direction } = ray;
  const object = raycastField(field, origin, direction);
  if (fabric && (object === null || fabric.distance <= object)) {
    return { pointerId, target: 'fabric', position: fabric.position, normal: fabric.normal };
  }
  const along = (t: number) => origin.map((o, k) => o + direction[k]! * t) as unknown as Vec3;
  if (object !== null) {
    const position = along(object);
    const gradient = [0, 1, 2].map((channel) => sampleField(field, ...position, channel));
    const length = Math.hypot(...gradient) || 1;
    return { pointerId, target: 'object', position, normal: gradient.map((g) => g / length) as unknown as Vec3 };
  }
  const nearest = Math.max(0, -(origin[0] * direction[0] + origin[1] * direction[1] + origin[2] * direction[2]));
  return { pointerId, target: 'none', position: along(nearest), normal: direction.map((d) => -d) as unknown as Vec3 };
}

/** Distance along the ray to the surface of the object, by sphere tracing its field, or null. */
export function raycastField(field: DistanceField, origin: Vec3, direction: Vec3): number | null {
  // The part of the ray inside the cube that the field covers.
  let near = 0;
  let far = Infinity;
  for (let k = 0; k < 3; k++) {
    const a = (-HALF_EXTENT - origin[k]!) / direction[k]!;
    const b = (HALF_EXTENT - origin[k]!) / direction[k]!;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  for (let t = near, step = 0; t < far && step < 256; step++) {
    const distance = sampleField(field, origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t);
    if (distance < 0.001) return t;
    // The field is not exact, so a step is a little short of the distance.
    t += Math.max(0.002, distance * 0.8);
  }
  return null;
}
