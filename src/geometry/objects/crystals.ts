// A cluster of quartz: six-sided prisms with uneven points that lean out from a faceted rock.

import type { ObjectMeshData } from '../../contracts/geometry';
import { anyNormal } from '../mesh/curve';
import { facetedSolid, type Plane, type ShadedMesh } from '../mesh/facets';
import { merge } from '../mesh/mesh';
import { add, cross, dot, normalize, scale, type Vec3 } from '../mesh/vec3';
import { sleeveObject } from './revolve';

/** Lean and heading in degrees: the crystal leans toward its heading, 0 toward the camera and 90 to the right. */
type Crystal = readonly [lean: number, heading: number, length: number, radius: number, out: number];
const CRYSTALS: readonly Crystal[] = [
  [5, 262, 1.62, 0.235, 0.04],
  // The medium ones.
  [15, 66, 1.22, 0.165, 0.23],
  [17, 296, 1.02, 0.155, 0.27],
  [14, 172, 1.26, 0.165, 0.22],
  [21, 12, 0.8, 0.145, 0.3],
  [18, 236, 0.86, 0.13, 0.28],
  // The small ones fill the gaps.
  [27, 108, 0.7, 0.11, 0.34],
  [30, 334, 0.56, 0.095, 0.38],
  [27, 206, 0.66, 0.1, 0.33],
  [28, 140, 0.62, 0.095, 0.34],
  [31, 42, 0.56, 0.092, 0.4],
  [38, 80, 0.44, 0.075, 0.44],
  [40, 354, 0.42, 0.07, 0.44],
  [38, 272, 0.46, 0.08, 0.42],
  [38, 188, 0.44, 0.075, 0.42],
];
/** Middle and half size of each rock. */
const ROCKS: readonly (readonly [Vec3, Vec3])[] = [
  [[0, -0.1, 0], [0.56, 0.33, 0.54]],
  [[0.33, -0.13, 0.2], [0.32, 0.23, 0.3]],
  [[-0.35, -0.13, 0.14], [0.3, 0.25, 0.3]],
  [[-0.04, -0.14, 0.38], [0.3, 0.19, 0.26]],
  [[-0.22, -0.13, -0.33], [0.32, 0.24, 0.28]],
  [[0.28, -0.13, -0.3], [0.3, 0.21, 0.28]],
];
const GROUND = -0.23;

export function buildCrystals(): ObjectMeshData {
  let state = 7;
  /** Evenly spread from -1 to 1, the same on every call of the app. */
  const random = () => ((state = (state * 48271) % 2147483647) / 2147483647) * 2 - 1;
  const parts: ShadedMesh[] = [...CRYSTALS.map((crystal) => prism(crystal, random)), ...ROCKS.map((rock) => boulder(rock, random))];
  const normals = new Float32Array(parts.reduce((sum, part) => sum + part.normals.length, 0));
  let at = 0;
  for (const part of parts) {
    normals.set(part.normals, at);
    at += part.normals.length;
  }
  return sleeveObject(merge(parts), 'y', 0.98, normals);
}

function prism([lean, heading, length, radius, out]: Crystal, random: () => number): ShadedMesh {
  const [tilt, turn] = [(lean * Math.PI) / 180, (heading * Math.PI) / 180];
  const away: Vec3 = [Math.sin(turn), 0, Math.cos(turn)];
  const axis = add(scale(away, Math.sin(tilt)), [0, Math.cos(tilt), 0]);
  const foot = scale(away, out * 0.6);
  const side = anyNormal(axis);
  const other = cross(axis, side);
  const start = random();
  const planes: Plane[] = [{ normal: scale(axis, -1), offset: -dot(axis, foot) }];
  for (let k = 0; k < 6; k++) {
    const angle = start + ((k + 0.09 * random()) * Math.PI) / 3;
    const outward = add(scale(side, Math.cos(angle)), scale(other, Math.sin(angle)));
    const wall = normalize(add(outward, scale(axis, 0.035)));
    planes.push({ normal: wall, offset: dot(wall, foot) + radius * (0.93 + 0.09 * random()) });
    // Quartz has a point of three large faces and three small ones between them.
    const face = normalize(add(outward, scale(axis, 0.82 + 0.06 * random())));
    const summit = add(foot, scale(axis, length + radius * ((k % 2) * 0.3 + 0.18 * random())));
    planes.push({ normal: face, offset: dot(face, summit) });
  }
  return facetedSolid(planes, 0.011);
}

function boulder([middle, half]: readonly [Vec3, Vec3], random: () => number): ShadedMesh {
  const count = 18;
  const planes: Plane[] = [{ normal: [0, -1, 0], offset: -GROUND }];
  for (let k = 0; k < count; k++) {
    // Directions spread evenly over the sphere, each a little off its place.
    const y = 1 - (2 * k + 1) / count;
    const angle = k * 2.39996 + 0.35 * random();
    const flat = Math.sqrt(1 - y * y);
    const normal = normalize([flat * Math.cos(angle) / half[0], (y + 0.15 * random()) / half[1], flat * Math.sin(angle) / half[2]]);
    const reach = Math.hypot(normal[0] * half[0], normal[1] * half[1], normal[2] * half[2]);
    planes.push({ normal, offset: dot(normal, middle) + reach * (0.9 + 0.08 * random()) });
  }
  return facetedSolid(planes, 0.022);
}
