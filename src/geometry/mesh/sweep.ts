// Rings along a curve, for spouts and handles.

import type { Curve, Vector3 } from 'three';
import { transportNormals } from './curve';
import { add, cross, scale, type Vec3 } from './vec3';

/** Half sizes of the oval cross section: across the plane of the curve, and in it. */
export interface Section {
  readonly wide: number;
  readonly tall: number;
  /** How far the ring leans along the curve, for each unit in the plane. */
  readonly slant?: number;
}

/** One ring for each station from 0 to 1, ready for `loft`. */
export function sweepRings(curve: Curve<Vector3>, stations: readonly number[], sides: number, section: (t: number, ring: number) => Section): Vec3[][] {
  const tangents = stations.map((t) => curve.getTangentAt(t).toArray());
  const normals = transportNormals(tangents);
  return stations.map((t, j) => {
    const { wide, tall, slant = 0 } = section(t, j);
    const centre = curve.getPointAt(t).toArray();
    const up = add(cross(tangents[j]!, normals[j]!), scale(tangents[j]!, slant));
    return Array.from({ length: sides }, (_, i) => {
      const angle = (i / sides) * 2 * Math.PI;
      return add(centre, add(scale(normals[j]!, wide * Math.cos(angle)), scale(up, tall * Math.sin(angle))));
    });
  });
}
