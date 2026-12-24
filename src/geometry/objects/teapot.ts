// A melon teapot: a round belly in soft lobes, a domed lid with a knob, a swan-neck spout and a loop handle.

import { CatmullRomCurve3, MathUtils, SplineCurve, Vector2, Vector3 } from 'three';
import type { ObjectMeshData } from '../../contracts/geometry';
import { loft, merge, type TriangleMesh } from '../mesh/mesh';
import { sweepRings } from '../mesh/sweep';
import { revolve, sleeveObject, type ProfilePoint } from './revolve';

const { smoothstep } = MathUtils;

/** [radius, height] pairs. Each list is one smooth curve; where two lists meet, the profile has a crease. */
const PROFILE: readonly (readonly (readonly [number, number])[])[] = [
  // Underside and foot ring.
  [[0, -0.512], [0.13, -0.512], [0.24, -0.514]],
  [[0.24, -0.514], [0.275, -0.527], [0.312, -0.526], [0.348, -0.507], [0.368, -0.476], [0.35, -0.445]],
  // Belly and shoulder.
  [[0.35, -0.445], [0.49, -0.37], [0.61, -0.21], [0.655, -0.01], [0.615, 0.18], [0.5, 0.325], [0.375, 0.4]],
  // Collar, and the gap under the lid.
  [[0.375, 0.4], [0.378, 0.418], [0.365, 0.432]],
  [[0.365, 0.432], [0.345, 0.434], [0.342, 0.446]],
  // Rim and dome of the lid.
  [[0.342, 0.446], [0.372, 0.45], [0.384, 0.466], [0.37, 0.484]],
  [[0.37, 0.484], [0.29, 0.54], [0.18, 0.59], [0.075, 0.622]],
  // Knob.
  [[0.075, 0.622], [0.052, 0.645], [0.058, 0.675]],
  [[0.058, 0.675], [0.105, 0.705], [0.122, 0.752], [0.09, 0.802], [0, 0.822]],
];
const LOBES = 12;

export function buildTeapot(): ObjectMeshData {
  return sleeveObject(merge([body(), spout(), handle()]), 'x', 0.98);
}

function body(): TriangleMesh {
  const profile: ProfilePoint[] = [];
  for (const part of PROFILE) {
    const curve = new SplineCurve(part.map(([r, y]) => new Vector2(r, y)));
    const points = curve.getSpacedPoints(Math.max(4, Math.ceil(curve.getLength() / 0.0195))).slice(profile.length === 0 ? 0 : 1);
    profile.push(...points.map(({ x, y }) => ({ r: x, y })));
  }
  return revolve(profile, LOBES * 14, (angle, y) => {
    const belly = smoothstep(y, -0.46, -0.2) * (1 - smoothstep(y, 0.2, 0.395));
    const lid = 0.7 * smoothstep(y, 0.485, 0.52) * (1 - smoothstep(y, 0.54, 0.615));
    // The lobes meet in a narrow valley, a little rounded.
    const lobe = Math.min(1, Math.hypot(Math.cos((angle * LOBES) / 2), 0.12));
    return { radius: 1 - 0.075 * (belly + lid) * (1 - lobe) ** 1.4 };
  });
}

function spout(): TriangleMesh {
  const curve = new CatmullRomCurve3([[0.4, -0.17], [0.6, -0.1], [0.755, 0.06], [0.83, 0.25], [0.95, 0.405]].map(([x, y]) => new Vector3(x, y, 0)));
  const sides = 48;
  // Wide where it grows out of the belly, narrow at the neck, and a little wider again at the lip.
  const tube = (wall: number) => (t: number) => {
    const reach = 0.066 + 0.15 * (1 - smoothstep(t, 0.05, 0.72)) + 0.012 * smoothstep(t, 0.82, 1);
    return { wide: 0.84 * reach - wall, tall: reach - wall, slant: -0.3 * smoothstep(t, 0.7, 1) };
  };
  const rings = [
    ...sweepRings(curve, stations(0, 0.985, 56), sides, tube(0)),
    // Around the lip, and back inside.
    ...sweepRings(curve, [0.997, 1, 0.997], sides, (t, ring) => tube(0.005 + 0.008 * ring)(t)),
    ...sweepRings(curve, stations(0.985, 0.5, 16), sides, tube(0.025)),
  ];
  return loft(rings, curve.getPointAt(0).toArray(), curve.getPointAt(0.5).toArray());
}

function handle(): TriangleMesh {
  const curve = new CatmullRomCurve3([[-0.42, 0.2], [-0.6, 0.275], [-0.8, 0.335], [-0.955, 0.265], [-0.985, 0.08], [-0.88, -0.11], [-0.7, -0.225], [-0.45, -0.26]]
    .map(([x, y]) => new Vector3(x, y, 0)));
  const rings = sweepRings(curve, stations(0, 1, 90), 32, (t) => {
    const root = 0.035 * (1 - smoothstep(t, 0.08, 0.3)) + 0.03 * smoothstep(t, 0.72, 0.92);
    const grip = 0.046 + 0.014 * Math.sin(Math.PI * t);
    return { wide: grip * 1.25 + root, tall: grip * 0.9 + root };
  });
  return loft(rings, curve.getPointAt(0).toArray(), curve.getPointAt(1).toArray());
}

const stations = (from: number, to: number, count: number) => Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));
