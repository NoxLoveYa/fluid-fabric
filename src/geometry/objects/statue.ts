// An abstract statue form: a flowing stack of swelling, three-lobed volumes that twist as they rise and end in a
// leaning tip, on a low round base.

import { SplineCurve, Vector2 } from 'three';
import type { ObjectMeshData } from '../../contracts/geometry';
import { revolve, sleeveObject, type ProfilePoint } from './revolve';

const BASE: readonly (readonly [number, number])[] = [[0, -0.93], [0.25, -0.93], [0.32, -0.905], [0.315, -0.87], [0.225, -0.84]];
const BODY: readonly (readonly [number, number])[] = [
  [0.225, -0.84], [0.17, -0.775], [0.225, -0.69], [0.37, -0.56], [0.425, -0.4], [0.335, -0.24], [0.265, -0.12],
  [0.315, 0.03], [0.385, 0.2], [0.33, 0.36], [0.22, 0.47], [0.2, 0.57], [0.245, 0.69], [0.21, 0.8], [0.13, 0.875],
  [0.065, 0.92], [0, 0.94],
];

/** How far the three lobes stand out, which fades toward the base and the tip. */
const lobeDepth = (y: number) => 0.3 * smooth(-0.84, -0.58, y) * (1 - smooth(0.7, 0.93, y));

export function buildStatue(sides = 192): ObjectMeshData {
  const profile: ProfilePoint[] = [];
  for (const part of [BASE, BODY]) {
    const curve = new SplineCurve(part.map(([r, y]) => new Vector2(r, y)));
    const points = curve.getSpacedPoints(Math.ceil(curve.getLength() / 0.011)).slice(profile.length === 0 ? 0 : 1);
    profile.push(...points.map(({ x, y }) => ({ r: Math.max(0, x), y })));
  }
  profile[profile.length - 1] = { r: 0, y: 0.94 };
  const mesh = revolve(profile, sides, (angle, y) => {
    // The axis winds up as a loose helix, so that the volumes swing from side to side.
    const sway = 0.085 * smooth(-0.86, -0.5, y);
    return {
      radius: 1 + lobeDepth(y) * Math.cos(3 * (angle - 2.9 * y)),
      x: sway * Math.sin(4.1 * (y + 0.86)),
      z: sway * (Math.cos(4.1 * (y + 0.86)) - 1) * 0.7,
    };
  });
  return sleeveObject(mesh, 'y', 0.98);
}
function smooth(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}
