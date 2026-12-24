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

/** Six-sided crystals, each from its foot to its tip, with a radius. They stand on a low rock. */
const CRYSTALS: readonly (readonly [foot: Vec, tip: Vec, radius: number])[] = [
  [[0, -0.6, 0], [-0.1, 0.8, 0], 0.2],
  [[0.12, -0.6, 0], [0.4, 0.35, 0.12], 0.14], [[-0.15, -0.6, 0.05], [-0.42, 0.17, 0.15], 0.13], [[0.02, -0.6, -0.12], [0.08, 0.45, -0.38], 0.14],
  [[0.04, -0.6, 0.15], [0.12, 0.02, 0.38], 0.12], [[0.2, -0.6, 0.1], [0.5, -0.18, 0.32], 0.08], [[-0.12, -0.6, 0.16], [-0.24, -0.2, 0.46], 0.08],
];

function crystals(): Patch[] {
  const rock = revolve([[0, -0.79], [0.42, -0.79], [0.54, -0.72], [0.48, -0.57], [0.28, -0.48], [0, -0.46]], (angle) => ({ r: 1 + 0.05 * Math.cos(5 * angle), x: 0, z: 0 }));
  return [rock, ...CRYSTALS.map(([foot, tip, radius]) => {
    const axis = unit(sub(tip, foot));
    const side = unit(cross(axis, [0, 0, 1]));
    const other = cross(axis, side);
    const point = (1.3 * radius) / Math.hypot(...sub(tip, foot));
    const line = (row: number) => foot.map((from, k) => from + (tip[k]! - from) * (row / 40)) as unknown as Vec;
    return patch(41, 37, (row, column) => {
      const angle = (column / 36) * 2 * Math.PI;
      // The distance to the wall of a hexagon.
      const reach = Math.max(0.002, radius * Math.min(1, (1 - row / 40) / point) / Math.cos(((angle + Math.PI / 6) % (Math.PI / 3)) - Math.PI / 6));
      return line(row).map((from, k) => from + reach * (Math.cos(angle) * side[k]! + Math.sin(angle) * other[k]!)) as unknown as Vec;
    }, line, 2 * Math.PI * radius);
  })];
}

/** The last turn of the shell, from the seam down the outside to the foot and back up along the axis: distance from the axis, height, and how much it belongs to the foot, which does not grow. */
const WHORL: readonly Vec[] = [
  [0.32, -0.46, 0], [0.45, -0.51, 0], [0.55, -0.6, 0], [0.6, -0.74, 0], [0.59, -0.91, 0.03], [0.5, -1.1, 0.15], [0.35, -1.29, 0.4],
  [0.22, -1.49, 0.8], [0.15, -1.75, 1], [0.08, -1.93, 1], [0.02, -1.6, 0.9], [0.05, -1.25, 0.45], [0.1, -0.95, 0.15], [0.17, -0.7, 0], [0.32, -0.46, 0],
];

function seashell(): Patch[] {
  const rows = 240;
  const ring = (row: number): Vec[] => {
    const turn = (row - rows + 1) / 48;
    const size = 1.58 ** turn;
    const heading = 0.1 + turn * 2 * Math.PI;
    const knob = 0.09 * (0.5 + 0.5 * Math.cos((turn + 0.09) * 16 * Math.PI)) ** 1.5;
    const flare = 0.28 * smooth(-0.27, 0.01, turn);
    return WHORL.map(([r, y, foot], i) => {
      const out = size * (r + (i === 2 || i === 3 ? knob : 0) + flare * smooth(0, 4, i) * (1 - smooth(4, 9, i)));
      return [out * Math.cos(heading), 0.96 + y * (size + (Math.min(1, 1.58 ** (turn + 1)) - size) * foot), out * Math.sin(heading)];
    });
  };
  const middle = (row: number) => [0, 1, 2].map((k) => ring(row).reduce((sum, point) => sum + point[k]!, 0) / WHORL.length) as unknown as Vec;
  const shell = patch(rows, WHORL.length, (row, column) => ring(row)[column]!, middle, 3.4);
  // The taut fabric closes the opening with a flat lid. It has a net of its own: with the net of the rings, the threads
  // would all run into its middle.
  const mouth = ring(rows - 1);
  const centre = middle(rows - 1);
  const lid = patch(2, WHORL.length, (row, column) => (row === 0 ? mouth[column]! : centre), () => centre, 3.4);
  // The mouth lies in a plane through the axis, and faces the way the shell grows.
  const out = unit([-mouth[0]![2], 0, mouth[0]![0]]);
  for (let i = 0; i < lid.points.length; i += POINT) {
    const [x, y, z] = [lid.points[i]!, lid.points[i + 1]!, lid.points[i + 2]!];
    lid.points.set(out, i + 3);
    // Flat places on the fabric. The first row ends at 3.4, which the painter takes for the way around.
    lid.points.set([3.4 + Math.hypot(x, z) - Math.hypot(mouth[0]![0], mouth[0]![2]), y], i + 6);
  }
  return [shell, lid];
}

const TEAPOT = [
  [0, -0.6], [0.3, -0.62], [0.35, -0.57], [0.47, -0.48], [0.59, -0.32], [0.63, -0.13], [0.59, 0.05], [0.48, 0.19], [0.36, 0.27],
  [0.35, 0.33], [0.28, 0.4], [0.17, 0.45], [0.06, 0.49], [0.09, 0.54], [0.115, 0.6], [0.08, 0.65], [0, 0.67],
] as const;

function teapot(): Patch[] {
  /** A smooth line through a few points. */
  const line = (points: readonly Vec[]) => Array.from({ length: 41 }, (_, i): Vec => {
    let level = points;
    while (level.length > 1) level = level.slice(1).map((b, k) => level[k]!.map((a, axis) => a + (b[axis]! - a) * (i / 40)) as unknown as Vec);
    return level[0]!;
  });
  return [
    revolve(TEAPOT, (angle, y) => ({ r: 1 - 0.05 * Math.abs(Math.sin(6 * angle)) ** 8 * smooth(-0.6, -0.35, y) * (1 - smooth(0.05, 0.26, y)), x: 0, z: 0 })),
    tube(line([[0.38, -0.32, 0], [0.82, -0.22, 0], [0.72, 0.12, 0], [0.92, 0.28, 0]]), (t) => (t > 0.99 ? 0.03 : 0.065 + 0.13 * (1 - smooth(0.05, 0.75, t)))),
    tube(line([[-0.42, 0.05, 0], [-1, 0.32, 0], [-1.28, 0, 0], [-0.98, -0.42, 0], [-0.42, -0.4, 0]]), () => 0.055),
  ];
}

function star(): Patch {
  const rows = 48;
  const lift = (row: number) => (row / (rows - 1) - 0.5) * Math.PI;
  const height = (row: number) => 0.36 * Math.sign(lift(row)) * Math.sqrt(1 - Math.cos(lift(row)) ** 1.45);
  const made = patch(rows, 121, (row, column) => {
    const angle = (column / 120) * 2 * Math.PI;
    const arm = Math.abs(((angle + Math.PI / 5) % (0.4 * Math.PI)) - Math.PI / 5);
    // A straight edge from each tip to the corner, both rounded.
    const reach = 0.87 / (Math.cos(arm) + 1.9 * (Math.hypot(Math.sin(arm), 0.11) - 0.11) - 0.12 * smooth(0.42, 0.63, arm));
    const size = Math.max(0.002, Math.cos(lift(row)));
    return [size * reach * Math.sin(angle), size * reach * Math.cos(angle) - 0.07, height(row)];
  }, (row) => [0, -0.07, height(row)], 4.6);
  // The threads run across and down, and do not meet in the middle of the front. The first row, hidden at the back, keeps
  // the way around, which the painter reads there.
  for (let i = 121 * POINT; i < made.points.length; i += POINT) made.points.set([made.points[i]! + 2.3, made.points[i + 1]! + 1], i + 6);
  return made;
}

/** Rounded limbs through knots of x, y, z and radius. Fins are flat: wide along the vector, and that share as thick. */
type Limb = readonly [knots: readonly (readonly [number, number, number, number])[], wide?: Vec, thin?: number];
const DRAGON: readonly Limb[] = [
  [[[0.44, 0.29, 0.03, 0.098], [0.33, 0.27, 0.02, 0.11], [0.22, 0.12, -0.01, 0.119], [0.23, -0.1, -0.01, 0.132], [0.23, -0.28, 0.02, 0.142], [0.08, -0.39, 0.05, 0.146], [-0.06, -0.26, 0.05, 0.143], [-0.14, -0.06, 0, 0.139], [-0.3, 0.05, -0.04, 0.132], [-0.45, -0.07, -0.05, 0.121], [-0.5, -0.27, -0.02, 0.11], [-0.62, -0.42, 0.04, 0.096], [-0.76, -0.34, 0.09, 0.078], [-0.82, -0.14, 0.08, 0.063], [-0.75, 0.05, 0.04, 0.045]]],
  [[[0.34, 0.31, -0.02, 0.094], [0.47, 0.35, 0.04, 0.147], [0.6, 0.33, 0.1, 0.117], [0.73, 0.32, 0.15, 0.082], [0.83, 0.33, 0.2, 0.073], [0.88, 0.33, 0.22, 0.035]]],
  [[[0.45, 0.23, 0.03, 0.082], [0.6, 0.17, 0.1, 0.059], [0.76, 0.14, 0.17, 0.041]]],
  [[[0.44, 0.43, 0.1, 0.053], [0.34, 0.52, 0.1, 0.05], [0.19, 0.55, 0.08, 0.043], [0.05, 0.53, 0.05, 0.036], [-0.05, 0.56, 0, 0.021]]],
  [[[0.67, 0.39, 0.19, 0.028], [0.56, 0.46, 0.2, 0.042], [0.41, 0.5, 0.18, 0.035]]],
  [[[0.41, 0.22, 0.11, 0.059], [0.28, 0.12, 0.11, 0.059], [0.16, 0.1, 0.1, 0.018]]],
  [[[0.33, 0.31, 0.11, 0.065], [0.15, 0.27, 0.09, 0.065], [-0.04, 0.31, 0.07, 0.019]]],
  [[[0.34, 0.43, 0.04, 0.065], [0.15, 0.47, -0.01, 0.065], [-0.03, 0.59, -0.06, 0.019]]],
  [[[0.5, 0.43, -0.03, 0.053], [0.43, 0.52, -0.1, 0.05], [0.31, 0.55, -0.19, 0.043], [0.2, 0.53, -0.28, 0.036], [0.09, 0.56, -0.32, 0.021]]],
  [[[0.71, 0.39, 0.09, 0.028], [0.65, 0.46, 0, 0.042], [0.53, 0.5, -0.1, 0.035]]],
  [[[0.49, 0.22, -0.06, 0.059], [0.4, 0.12, -0.15, 0.059], [0.31, 0.1, -0.24, 0.018]]],
  [[[0.43, 0.31, -0.11, 0.065], [0.29, 0.27, -0.23, 0.065], [0.16, 0.31, -0.36, 0.019]]],
  [[[0.38, 0.43, -0.06, 0.065], [0.23, 0.47, -0.17, 0.065], [0.07, 0.59, -0.27, 0.019]]],
  [[[0.56, 0.37, 0.19, 0.047], [0.56, 0.42, 0.19, 0.047]]],
  [[[0.75, 0.3, 0.28, 0.026], [0.52, 0.2, 0.32, 0.028], [0.36, 0.19, 0.28, 0.026], [0.25, 0.26, 0.25, 0.023], [0.16, 0.25, 0.25, 0.014]]],
  [[[0.14, 0.2, -0.01, 0.054], [0.09, 0.13, -0.01, 0.054], [0.04, 0.04, -0.01, 0.014]]],
  [[[0.15, -0.06, -0.02, 0.058], [0.08, -0.16, 0, 0.058], [0.02, -0.27, 0.02, 0.015]]],
  [[[0.18, -0.22, 0.02, 0.062], [0.03, -0.25, 0.03, 0.062], [-0.12, -0.29, 0.05, 0.015]]],
  [[[0.09, -0.32, 0.06, 0.063], [0, -0.18, 0.05, 0.063], [-0.1, -0.04, 0.05, 0.016]]],
  [[[0.02, -0.22, 0.05, 0.061], [0.04, -0.09, 0.03, 0.061], [0.05, 0.05, 0.01, 0.015]]],
  [[[-0.06, -0.01, 0, 0.06], [-0.08, 0.07, -0.02, 0.06], [-0.12, 0.16, -0.04, 0.015]]],
  [[[-0.3, 0.14, -0.04, 0.057], [-0.37, 0.14, -0.04, 0.057], [-0.45, 0.12, -0.04, 0.014]]],
  [[[-0.51, -0.05, -0.05, 0.054], [-0.6, -0.1, -0.03, 0.054], [-0.67, -0.17, -0.01, 0.013]]],
  [[[-0.57, -0.29, -0.01, 0.05], [-0.69, -0.32, 0.02, 0.05], [-0.81, -0.37, 0.05, 0.012]]],
  [[[-0.67, -0.37, 0.05, 0.045], [-0.73, -0.26, 0.07, 0.045], [-0.8, -0.16, 0.08, 0.011]]],
  [[[-0.77, -0.25, 0.09, 0.04], [-0.75, -0.14, 0.08, 0.04], [-0.73, -0.03, 0.07, 0.01]]],
  [[[-0.75, 0.02, 0.04, 0.047], [-0.74, 0.15, 0.05, 0.049], [-0.73, 0.27, 0.05, 0.012]]],
  [[[-0.75, 0.02, 0.04, 0.047], [-0.68, 0.1, 0.06, 0.049], [-0.63, 0.18, 0.09, 0.012]]],
  [[[-0.75, 0.02, 0.04, 0.047], [-0.82, 0.11, 0.04, 0.049], [-0.87, 0.19, 0.04, 0.012]]],
  [[[0.17, -0.28, 0.09, 0.11], [0.05, -0.42, 0.21, 0.074], [0.16, -0.61, 0.2, 0.051], [0.27, -0.61, 0.24, 0.035]]],
  [[[0.23, -0.24, -0.08, 0.102], [0.34, -0.39, -0.16, 0.07], [0.52, -0.35, -0.05, 0.047], [0.62, -0.32, 0.01, 0.035]]],
  [[[-0.47, -0.23, 0.06, 0.11], [-0.33, -0.37, 0.17, 0.074], [-0.44, -0.61, 0.17, 0.051], [-0.33, -0.61, 0.21, 0.035]]],
  [[[-0.47, -0.23, -0.08, 0.102], [-0.39, -0.39, -0.2, 0.07], [-0.51, -0.61, -0.19, 0.051], [-0.4, -0.61, -0.23, 0.035]]],
  [[[0.66, -0.22, 0.05, 0.102], [0.66, -0.17, 0.05, 0.102]]],
];
const KOI: readonly Limb[] = [
  [[[0.92, -0.08, 0.26, 0.053], [0.85, -0.05, 0.22, 0.113], [0.71, -0.03, 0.15, 0.177], [0.55, -0.01, 0.06, 0.203], [0.38, 0.02, -0.03, 0.233], [0.18, 0.04, -0.1, 0.245], [-0.01, 0.02, -0.13, 0.222], [-0.18, -0.04, -0.11, 0.177], [-0.3, -0.09, -0.04, 0.128], [-0.45, -0.09, 0.06, 0.083]], [0, 1, 0], 0.8],
  [[[-0.39, -0.07, 0.03, 0.083], [-0.58, 0.05, 0.08, 0.151], [-0.75, 0.17, 0.12, 0.143], [-0.88, 0.26, 0.15, 0.053]], [0.55, 0.83, 0], 0.18],
  [[[-0.39, -0.1, 0.03, 0.068], [-0.54, -0.19, 0.08, 0.143], [-0.66, -0.3, 0.12, 0.128], [-0.73, -0.38, 0.15, 0.045]], [-0.6, 0.8, 0], 0.18],
  [[[0.41, 0.22, -0.04, 0.038], [0.26, 0.29, -0.09, 0.105], [0.08, 0.3, -0.11, 0.12], [-0.12, 0.17, -0.1, 0.038]], [0.2, 0.98, 0], 0.18],
  [[[0.49, -0.12, 0.15, 0.038], [0.32, -0.17, 0.18, 0.083], [0.17, -0.22, 0.17, 0.075], [0.11, -0.24, 0.16, 0.023]], [0.3, 0.95, 0], 0.22],
  [[[0.06, -0.14, -0.01, 0.03], [-0.09, -0.23, 0.04, 0.06], [-0.18, -0.27, 0.06, 0.023]], [0.3, 0.95, 0], 0.25],
  [[[-0.18, -0.13, -0.06, 0.038], [-0.3, -0.22, -0.02, 0.06], [-0.37, -0.26, 0, 0.023]], [0.3, 0.95, 0], 0.25],
  [[[0.67, 0, 0.26, 0.041], [0.67, 0.05, 0.26, 0.041]]],
  [[[0.79, -0.11, 0.26, 0.024], [0.77, -0.17, 0.28, 0.024], [0.71, -0.21, 0.28, 0.02], [0.67, -0.22, 0.25, 0.012]]],
];

function limb([knots, wide = [0, 0, 1], thin = 1]: Limb): Patch {
  const last = (knots.length - 1) * 7;
  const at = (i: number) => {
    const span = Math.min(knots.length - 2, Math.floor(i / 7));
    const f = i / 7 - span;
    const knot = (k: number) => knots[Math.min(knots.length - 1, Math.max(0, k))]!;
    return [0, 1, 2, 3].map((k) => {
      const [a, b, c, d] = [knot(span - 1)[k]!, knot(span)[k]!, knot(span + 1)[k]!, knot(span + 2)[k]!];
      return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
    }) as unknown as readonly [number, number, number, number];
  };
  // Two more rows at each end close it with a round cap.
  const rows = Array.from({ length: last + 5 }, (_, i) => {
    const [x, y, z, radius] = at(Math.min(last, Math.max(0, i - 2)));
    const [bx, by, bz] = at(Math.min(last - 1, Math.max(0, i - 2)));
    const [cx, cy, cz] = at(Math.min(last, Math.max(1, i - 1)));
    const way = unit([cx - bx, cy - by, cz - bz]);
    const angle = [1.5, 0.8][i] ?? [1.5, 0.8][last + 4 - i] ?? 0;
    const past = (i < 2 ? -1 : 1) * radius * thin * Math.sin(angle);
    const centre: Vec = [x + way[0] * past, y + way[1] * past, z + way[2] * past];
    const side = unit(cross(cross(way, wide), way));
    return { centre, side, up: cross(way, side), radius: radius * Math.cos(angle) };
  });
  const columns = 21;
  return patch(rows.length, columns, (i, j) => {
    const { centre, side, up, radius } = rows[i]!;
    const angle = (j / (columns - 1)) * 2 * Math.PI;
    return [0, 1, 2].map((k) => centre[k]! + radius * (Math.cos(angle) * side[k]! + thin * Math.sin(angle) * up[k]!)) as unknown as Vec;
  }, (i) => rows[i]!.centre, 2 * Math.PI * Math.max(...knots.map(([, , , radius]) => radius)));
}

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
  dragon: () => DRAGON.map(limb),
  koi: () => KOI.map(limb),
  crystals,
  seashell,
  teapot,
  star: () => [star()],
  // The own model of a user is not known here. A pebble stands for it.
  upload: () => [revolve(Array.from({ length: 24 }, (_, i) => [0.8 * Math.sin((i / 23) * Math.PI), -0.62 * Math.cos((i / 23) * Math.PI)] as const),
    (angle, y) => ({ r: 1 + 0.1 * Math.cos(2 * angle + 2 * y), x: 0.08 * y, z: 0 }))],
};

/** Where the fluid comes down: on the highest part that faces the camera. */
export const POUR_AT: Readonly<Record<ObjectKind, Vec>> = {
  knot: [-0.12, 0.8, 0.1], sphere: [0.05, 0.86, 0.1], vase: [0, 0.9, 0.05], balloonDog: [-0.05, 0.06, 0.02], statue: [0.06, 0.92, -0.05],
  dragon: [0.51, 0.49, 0.07],
  koi: [0.46, 0.25, 0.03],
  crystals: [-0.08, 0.78, 0.03], seashell: [0, 0.9, 0.03], teapot: [0.02, 0.66, 0.05], star: [0, 0.78, 0.03],
  upload: [0, 0.6, 0.1],
};

export const buildShape = (kind: ObjectKind): Patch[] => SHAPES[kind]();
