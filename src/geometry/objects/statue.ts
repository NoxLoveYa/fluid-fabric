// An abstract statue form: a flowing stack of swelling, three-lobed volumes that twist as they rise and end in a
// leaning tip, on a low round base.

import { SplineCurve, Vector2 } from 'three';
import type { ObjectMeshData } from '../../contracts/geometry';
import { revolve, sleeveObject, type ProfilePoint } from './revolve';

const BASE: readonly (readonly [number, number])[] = [[0, -0.93], [0.26, -0.93], [0.335, -0.905], [0.33, -0.865], [0.24, -0.835]];
const BODY: readonly (readonly [number, number])[] = [
  [0.24, -0.835], [0.165, -0.775], [0.215, -0.69], [0.39, -0.58], [0.455, -0.43], [0.375, -0.28], [0.22, -0.16],
  [0.235, -0.06], [0.37, 0.07], [0.43, 0.21], [0.345, 0.34], [0.19, 0.43], [0.2, 0.52], [0.285, 0.62], [0.27, 0.72],
  [0.16, 0.82], [0.075, 0.9], [0.03, 0.97], [0, 1],
];

/** How far the three lobes stand out, which fades toward the base and the tip. */
const lobeDepth = (y: number) => 0.24 * smooth(-0.84, -0.6, y) * (1 - smooth(0.8, 0.98, y));

export function buildStatue(sides = 160): ObjectMeshData {
  const profile: ProfilePoint[] = [];
  for (const part of [BASE, BODY]) {
    const curve = new SplineCurve(part.map(([r, y]) => new Vector2(r, y)));
    const points = curve.getSpacedPoints(Math.ceil(curve.getLength() / 0.012)).slice(profile.length === 0 ? 0 : 1);
    profile.push(...points.map(({ x, y }) => ({ r: Math.max(0, x), y })));
  }
  profile[profile.length - 1] = { r: 0, y: 1 };
  const mesh = revolve(profile, sides, (angle, y) => ({
    radius: 1 + lobeDepth(y) * Math.cos(3 * (angle - 2.3 * y)),
    // A gentle S, so that the axis itself flows.
    x: 0.085 * Math.sin(2.6 * (y + 0.93)),
    z: 0.04 * Math.sin(3.7 * (y + 0.93)) * smooth(-0.85, -0.4, y),
  }));
  return sleeveObject(mesh, 'y', 0.98);
}

function smooth(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}
