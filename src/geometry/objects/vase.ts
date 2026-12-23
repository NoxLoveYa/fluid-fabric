// A vessel with a ringed foot, a full belly, a narrow neck and a flared lip. The wall has a thickness, so the
// mouth is open and the surface is still closed.

import { SplineCurve, Vector2 } from 'three';
import type { ObjectMeshData } from '../../contracts/geometry';
import { revolve, sleeveObject, type ProfilePoint } from './revolve';

/** [radius, height] pairs. Each list is one smooth curve; where two lists meet, the profile has a crease. */
const PROFILE: readonly (readonly (readonly [number, number])[])[] = [
  // Underside of the foot and its rounded rim.
  [[0, -0.905], [0.12, -0.905], [0.245, -0.92]],
  [[0.245, -0.92], [0.29, -0.905], [0.295, -0.865], [0.265, -0.835]],
  // Waist above the foot, belly, shoulder, neck and the outside of the lip.
  [[0.265, -0.835], [0.235, -0.805], [0.27, -0.755], [0.405, -0.65], [0.53, -0.46], [0.575, -0.24], [0.535, -0.02],
    [0.415, 0.17], [0.265, 0.33], [0.175, 0.48], [0.155, 0.62], [0.185, 0.74], [0.27, 0.835], [0.355, 0.885]],
  // Rounded top of the lip.
  [[0.355, 0.885], [0.37, 0.912], [0.345, 0.932], [0.305, 0.915]],
  // Inside, down to the bottom.
  [[0.305, 0.915], [0.21, 0.835], [0.125, 0.735], [0.095, 0.62], [0.115, 0.48], [0.205, 0.33], [0.355, 0.165],
    [0.47, -0.02], [0.51, -0.24], [0.465, -0.45], [0.345, -0.63], [0.19, -0.745], [0, -0.775]],
];

export function buildVase(sides = 144): ObjectMeshData {
  const profile: ProfilePoint[] = [];
  for (const part of PROFILE) {
    const curve = new SplineCurve(part.map(([r, y]) => new Vector2(r, y)));
    const count = Math.max(6, Math.ceil(curve.getLength() / 0.016));
    // The first point of a part is the last one of the part before it.
    const points = curve.getSpacedPoints(count).slice(profile.length === 0 ? 0 : 1);
    profile.push(...points.map(({ x, y }) => ({ r: x, y })));
  }
  return sleeveObject(revolve(profile, sides), 'y', 0.98);
}
