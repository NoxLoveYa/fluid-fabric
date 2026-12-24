// Light versions of the built-in objects, only good enough for a picture of 320 by 240: grids of points with a normal and
// a place on the fabric. The outlines follow src/geometry/, which this side of the app does not import.

import type { ObjectKind } from '../../../contracts/settings';

type Vec = readonly [number, number, number];
/** A grid of points. Neighbours form quads. */
export interface Patch {
  readonly rows: number;
  readonly columns: number;
  /** Per point: position, normal, and the way along both directions of the fabric in world units. */
  readonly points: Float32Array;
  readonly fluid: boolean;
}
export const POINT = 8;

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};
const smooth = (from: number, to: number, value: number) => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** Takes the positions, and works out the normals. They point away from the row's `centre`. */
function patch(
  rows: number, columns: number, place: (row: number, column: number) => Vec, centre: (row: number) => Vec,
  around: number, fluid = false,
): Patch {
  const points = new Float32Array(rows * columns * POINT);
  const at = Array.from({ length: rows }, (_, i) => Array.from({ length: columns }, (_, j) => place(i, j)));
  let along = 0;
  for (let i = 0; i < rows; i++) {
    if (i > 0) along += Math.hypot(...sub(centre(i), centre(i - 1)));
    for (let j = 0; j < columns; j++) {
      const here = at[i]![j]!;
      const down = sub(at[Math.min(rows - 1, i + 1)]![j]!, at[Math.max(0, i - 1)]![j]!);
      const side = sub(at[i]![(j + 1) % (columns - 1)]!, at[i]![(j + columns - 2) % (columns - 1)]!);
      let normal = unit(cross(down, side));
      const out = sub(here, centre(i));
      if (normal[0] * out[0] + normal[1] * out[1] + normal[2] * out[2] < 0) normal = [-normal[0], -normal[1], -normal[2]];
      points.set([...here, ...normal, (j / (columns - 1)) * around, along], (i * columns + j) * POINT);
    }
  }
  return { rows, columns, points, fluid };
}

/** A tube around a line of points, with a radius for each point. */
export function tube(line: readonly Vec[], radius: (t: number) => number, closed = false, fluid = false): Patch {
  const n = line.length;
  const columns = 25;
  const tangents = line.map((_, i) => unit(sub(line[closed ? (i + 1) % (n - 1) : Math.min(n - 1, i + 1)]!, line[closed ? (i + n - 2) % (n - 1) : Math.max(0, i - 1)]!)));
  let normal = unit(cross(Math.abs(tangents[0]![1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], tangents[0]!));
  const frames = tangents.map((t) => {
    const d = normal[0] * t[0] + normal[1] * t[1] + normal[2] * t[2];
    normal = unit([normal[0] - t[0] * d, normal[1] - t[1] * d, normal[2] - t[2] * d]);
    return [normal, cross(t, normal)] as const;
  });
  const widest = Math.max(...line.map((_, i) => radius(i / (n - 1))));
  return patch(n, columns, (i, j) => {
    const angle = (j / (columns - 1)) * 2 * Math.PI;
    const [a, b] = frames[i]!;
    const r = radius(i / (n - 1));
    return [0, 1, 2].map((k) => line[i]![k]! + r * (Math.cos(angle) * a[k]! + Math.sin(angle) * b[k]!)) as unknown as Vec;
  }, (i) => line[i]!, 2 * Math.PI * widest, fluid);
}

function revolve(profile: readonly (readonly [r: number, y: number])[], warp: (angle: number, y: number) => { r: number; x: number; z: number }): Patch {
  const rows = 90;
  const columns = 97;
  // Straight pieces between the points of the profile, rounded by a Catmull-Rom curve.
  const sample = (t: number): readonly [number, number] => {
    const p = t * (profile.length - 1);
    const i = Math.min(profile.length - 2, Math.floor(p));
    const f = p - i;
    const at = (k: number) => profile[Math.min(profile.length - 1, Math.max(0, k))]!;
    const mix = (k: 0 | 1) => {
      const [a, b, c, d] = [at(i - 1)[k], at(i)[k], at(i + 1)[k], at(i + 2)[k]];
      return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
    };
    return [Math.max(0.001, mix(0)), mix(1)];
  };
  const widest = Math.max(...profile.map(([r]) => r));
  const centre = (i: number): Vec => {
    const [, y] = sample(i / (rows - 1));
    const { x, z } = warp(0, y);
    return [x, y, z];
  };
  return patch(rows, columns, (i, j) => {
    const angle = (j / (columns - 1)) * 2 * Math.PI;
    const [r, y] = sample(i / (rows - 1));
    const { r: factor, x, z } = warp(angle, y);
    return [x + r * factor * Math.cos(angle), y, z + r * factor * Math.sin(angle)];
  }, centre, 2 * Math.PI * widest);
}

const straight = () => ({ r: 1, x: 0, z: 0 });

function knot(): Patch {
  const scale = (1 - 0.138) / 1.5;
  const line = Array.from({ length: 181 }, (_, i): Vec => {
    const t = (i / 180) * 2 * Math.PI;
    const ring = (2 + Math.cos(3 * t)) / 2;
    return [scale * ring * Math.cos(2 * t), scale * ring * Math.sin(2 * t), (scale * Math.sin(3 * t)) / 2];
  });
  return tube(line, () => 0.138, true);
}

const HEAD: Vec = [0.52, 0.34, 0];
const CHEST: Vec = [0.34, -0.1, 0];
const HIP: Vec = [-0.42, -0.1, 0];
const TAIL: Vec = [-0.7, 0.3, 0];
const SAUSAGES: readonly (readonly [from: Vec, bend: Vec, to: Vec, radius: number, open: boolean])[] = [
  [HEAD, [0.78, 0.37, 0], [1.04, 0.33, 0], 0.125, true],
  ...[-1, 1].map((z) => [HEAD, [0.55, 0.62, 0.24 * z], [0.34, 0.93, 0.19 * z], 0.098, true] as const),
  [CHEST, [0.43, 0.12, 0], HEAD, 0.128, false],
  [HIP, [-0.04, -0.06, 0], CHEST, 0.16, false],
  ...[-1, 1].map((z) => [CHEST, [0.45, -0.3, 0.3 * z], [0.5, -0.76, 0.2 * z], 0.122, true] as const),
  ...[-1, 1].map((z) => [HIP, [-0.45, -0.3, 0.3 * z], [-0.54, -0.76, 0.2 * z], 0.122, true] as const),
  [HIP, [-0.66, 0.02, 0], TAIL, 0.082, false],
  [TAIL, [-0.735, 0.445, 0], [-0.77, 0.59, 0], 0.112, true],
];

function balloonDog(): Patch[] {
  const quarter = (x: number) => Math.sqrt(1 - (1 - Math.min(1, Math.max(0, x))) ** 2);
  return SAUSAGES.map(([from, bend, to, radius, open]) => {
    const line = Array.from({ length: 29 }, (_, i): Vec => {
      const t = (1 - Math.cos((i / 28) * Math.PI)) / 2;
      return [0, 1, 2].map((k) => (1 - t) ** 2 * from[k]! + 2 * t * (1 - t) * bend[k]! + t * t * to[k]!) as unknown as Vec;
    });
    const length = line.slice(1).reduce((sum, point, i) => sum + Math.hypot(...sub(point, line[i]!)), 0);
    return tube(line, (i) => {
      const s = ((1 - Math.cos(i * Math.PI)) / 2) * length;
      const twist = (past: number) => 0.034 + (radius - 0.034) * quarter(past / (radius * 0.85));
      return Math.max(0.002, Math.min(twist(s), open ? radius * quarter((length - s) / radius) : twist(length - s)));
    });
  });
}

const VASE = [
  [0, -0.905], [0.24, -0.915], [0.295, -0.875], [0.235, -0.8], [0.405, -0.65], [0.53, -0.46], [0.575, -0.24], [0.535, -0.02],
  [0.415, 0.17], [0.265, 0.33], [0.175, 0.48], [0.155, 0.62], [0.185, 0.74], [0.27, 0.835], [0.36, 0.895], [0.33, 0.93],
  [0.24, 0.86], [0.1, 0.74],
] as const;
const STATUE = [
  [0, -0.93], [0.25, -0.93], [0.32, -0.9], [0.225, -0.84], [0.17, -0.775], [0.225, -0.69], [0.37, -0.56], [0.425, -0.4], [0.335, -0.24],
  [0.265, -0.12], [0.315, 0.03], [0.385, 0.2], [0.33, 0.36], [0.22, 0.47], [0.2, 0.57], [0.245, 0.69], [0.21, 0.8], [0.13, 0.875],
  [0.065, 0.92], [0, 0.94],
] as const;

const SHAPES: Readonly<Record<ObjectKind, () => Patch[]>> = {
  knot: () => [knot()],
  sphere: () => [revolve(Array.from({ length: 24 }, (_, i) => [0.86 * Math.sin((i / 23) * Math.PI), -0.86 * Math.cos((i / 23) * Math.PI)] as const), straight)],
  vase: () => [revolve(VASE, straight)],
  balloonDog,
  statue: () => [revolve(STATUE, (angle, y) => {
    const sway = 0.085 * smooth(-0.86, -0.5, y);
    const lobes = 0.3 * smooth(-0.84, -0.58, y) * (1 - smooth(0.7, 0.93, y));
    return {
      r: 1 + lobes * Math.cos(3 * (angle - 2.9 * y)),
      x: sway * Math.sin(4.1 * (y + 0.86)), z: sway * (Math.cos(4.1 * (y + 0.86)) - 1) * 0.7,
    };
  })],
  dragon: () => SHAPES.sphere(),
  koi: () => SHAPES.sphere(),
  crystals: () => SHAPES.sphere(),
  seashell: () => SHAPES.sphere(),
  teapot: () => SHAPES.sphere(),
  star: () => SHAPES.sphere(),
  // The own model of a user is not known here. A pebble stands for it.
  upload: () => [revolve(Array.from({ length: 24 }, (_, i) => [0.8 * Math.sin((i / 23) * Math.PI), -0.62 * Math.cos((i / 23) * Math.PI)] as const),
    (angle, y) => ({ r: 1 + 0.1 * Math.cos(2 * angle + 2 * y), x: 0.08 * y, z: 0 }))],
};

/** Where the fluid comes down: on the highest part that faces the camera. */
export const POUR_AT: Readonly<Record<ObjectKind, Vec>> = {
  knot: [-0.12, 0.8, 0.1], sphere: [0.05, 0.86, 0.1], vase: [0, 0.9, 0.05], balloonDog: [-0.05, 0.06, 0.02], statue: [0.06, 0.92, -0.05],
  dragon: [0.05, 0.86, 0.1],
  koi: [0.05, 0.86, 0.1],
  crystals: [0.05, 0.86, 0.1],
  seashell: [0.05, 0.86, 0.1],
  teapot: [0.05, 0.86, 0.1],
  star: [0.05, 0.86, 0.1],
  upload: [0, 0.6, 0.1],
};

export const buildShape = (kind: ObjectKind): Patch[] => SHAPES[kind]();
