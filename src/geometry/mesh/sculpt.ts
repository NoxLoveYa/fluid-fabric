// Forms that follow a bent line: limbs, horns, locks, and a body with scales.

import { loft, type TriangleMesh } from './mesh';
import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec3';

/** A point of the line, the radius there, and roughly where its upper side faces. Without the last, it is as before. */
export type Knot = readonly [x: number, y: number, z: number, radius: number, up?: Vec3];

const SAMPLES = 240;

/** A smooth line through the knots with a radius and a frame. Places along it go from 0 to 1 by length. */
export class Spine {
  readonly length: number;
  private readonly samples: { at: Vec3; radius: number; side: Vec3; up: Vec3; along: Vec3 }[];

  constructor(knots: readonly Knot[]) {
    let up: Vec3 = [0, 1, 0];
    const rows = knots.map(([x, y, z, radius, turned]) => [x, y, z, radius, ...(up = turned ?? up)]);
    const raw = Array.from({ length: SAMPLES + 1 }, (_, i) => through(rows, (i / SAMPLES) * (rows.length - 1)));
    const walked = [0];
    for (let i = 1; i <= SAMPLES; i++) walked.push(walked[i - 1]! + length(sub(point(raw[i]!), point(raw[i - 1]!))));
    this.length = walked[SAMPLES]!;
    let segment = 0;
    const even = Array.from({ length: SAMPLES + 1 }, (_, i) => {
      const target = (i / SAMPLES) * this.length;
      while (segment < SAMPLES - 1 && walked[segment + 1]! < target) segment++;
      const f = (target - walked[segment]!) / (walked[segment + 1]! - walked[segment]!);
      return raw[segment]!.map((value, k) => value + (raw[segment + 1]![k]! - value) * f);
    });
    this.samples = even.map((row, i) => {
      const along = normalize(sub(point(even[Math.min(SAMPLES, i + 1)]!), point(even[Math.max(0, i - 1)]!)));
      const hint: Vec3 = [row[4]!, row[5]!, row[6]!];
      const straight = normalize(sub(hint, scale(along, dot(hint, along))));
      return { at: point(row), radius: row[3]!, side: cross(straight, along), up: straight, along };
    });
  }

  /** The place `x` to the side of the line and `y` above it. */
  place(t: number, x: number, y: number, ahead = 0): Vec3 {
    const s = Math.min(1, Math.max(0, t)) * SAMPLES;
    const i = Math.min(SAMPLES - 1, Math.floor(s));
    const [a, b] = [this.samples[i]!, this.samples[i + 1]!];
    const mix = (k: number) => {
      const from = a.at[k]! + a.side[k]! * x + a.up[k]! * y + a.along[k]! * ahead;
      return from + (b.at[k]! + b.side[k]! * x + b.up[k]! * y + b.along[k]! * ahead - from) * (s - i);
    };
    return [mix(0), mix(1), mix(2)];
  }

  radius(t: number): number {
    const s = Math.min(1, Math.max(0, t)) * SAMPLES;
    const i = Math.min(SAMPLES - 1, Math.floor(s));
    return this.samples[i]!.radius + (this.samples[i + 1]!.radius - this.samples[i]!.radius) * (s - i);
  }

  up(t: number): Vec3 {
    return this.samples[Math.round(t * SAMPLES)]!.up;
  }
}

const point = (row: readonly number[]): Vec3 => [row[0]!, row[1]!, row[2]!];

/** Catmull-Rom through the rows, value by value. */
export function through(rows: readonly (readonly number[])[], at: number): number[] {
  const i = Math.min(rows.length - 2, Math.floor(at));
  const f = at - i;
  const [b, c] = [rows[i]!, rows[i + 1]!];
  // A row beyond each end keeps the curve straight there.
  const a = rows[i - 1] ?? b.map((value, k) => 2 * value - c[k]!);
  const d = rows[i + 2] ?? c.map((value, k) => 2 * value - b[k]!);
  return b.map((q, k) => {
    const [p, r, s] = [a[k]!, c[k]!, d[k]!];
    return q + 0.5 * f * (r - p + f * (2 * p - 5 * q + 4 * r - s + f * (3 * (q - r) + s - p)));
  });
}

/** More rows on the smooth line through these, for forms that take straight pieces. */
export function curved(...rows: (readonly [number, number, number, number])[]): [number, number, number, number][] {
  const steps = (rows.length - 1) * 5;
  return Array.from({ length: steps + 1 }, (_, i) => through(rows, i / 5) as [number, number, number, number]);
}

/** 0 at x = 0, then a quarter circle up to 1 at x = 1. */
export function quarter(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return Math.sqrt(t * (2 - t));
}

/** How far the surface is from the line at an angle that runs from the side, over the upper side at a quarter turn. */
type Section = (t: number, angle: number) => number;

/** A limb with rounded ends. `wide` and `tall` press its round section flat. */
export function limb(knots: readonly Knot[], rings: number, sides: number, wide = 1, tall = 1, section: Section = () => 1): TriangleMesh {
  const spine = new Spine(knots);
  const [first, last] = [spine.radius(0), spine.radius(1)];
  const points = Array.from({ length: rings }, (_, j) => {
    const t = (1 - Math.cos((Math.PI * (j + 0.5)) / rings)) / 2;
    const r = spine.radius(t) * quarter((t * spine.length) / first) * quarter(((1 - t) * spine.length) / last);
    return Array.from({ length: sides }, (_, i) => {
      const angle = (i / sides) * 2 * Math.PI;
      const reach = r * section(t, angle);
      return spine.place(t, wide * reach * Math.cos(angle), tall * reach * Math.sin(angle));
    });
  });
  return loft(points, spine.place(0, 0, 0), spine.place(1, 0, 0));
}

export const ball = ([x, y, z]: Vec3, radius: number, rings = 22, sides = 28): TriangleMesh =>
  limb([[x, y - radius, z, radius, [1, 0, 0]], [x, y + radius, z, radius]], rings, sides);

export interface Coat {
  /** Scales around the body, and the columns of vertices over each of them (even). */
  readonly around: number;
  readonly columns: number;
  /** Length of a scale over its width. */
  readonly stretch: number;
  /** How high the free edge stands, over the radius. */
  readonly relief: number;
  /** 1 where there are scales, 0 where only the straight edges of plates run across. */
  readonly round: (t: number, angle: number) => number;
  /** Shape of the body without its scales, as [x, y] from the line. */
  readonly section: (t: number, angle: number) => readonly [number, number];
}

/** Places over one row of scales at which there is a ring of vertices, and how high the scale stands there. */
const ROW = [[0.04, 0], [0.4, 0.62], [0.8, 1], [1, 0.9]] as const;

/**
 * A body covered in scales. The rings of vertices bend along the free edges of the scales, so that few of them give a
 * crisp edge. The scales point toward the end of the line and get smaller with the radius.
 */
export function scaledBody(spine: Spine, { around, columns, stretch, relief, round, section }: Coat): TriangleMesh {
  const sides = around * columns;
  // Rows that have passed at each place, when each is as long as the body is thick there.
  const passed = [0];
  for (let i = 1; i <= SAMPLES; i++) passed.push(passed[i - 1]! + spine.length / SAMPLES / ((2 * Math.PI * spine.radius(i / SAMPLES) * stretch) / around));
  const rows = Math.round(passed[SAMPLES]!);
  const placeOf = (row: number) => {
    const target = Math.min(1, Math.max(0, row / rows)) * passed[SAMPLES]!;
    let [low, high] = [0, SAMPLES];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (passed[middle]! < target) low = middle;
      else high = middle;
    }
    return (low + (target - passed[low]!) / (passed[high]! - passed[low]!)) / SAMPLES;
  };
  const lobe = (column: number, row: number) => 1 - (((2 * column) / columns + (row % 2)) % 2 - 1) ** 2;
  const rings: Vec3[][] = [];
  for (let row = 0; row < rows; row++) {
    for (const [along, height] of ROW) {
      rings.push(Array.from({ length: sides }, (_, i) => {
        const angle = (i / sides) * 2 * Math.PI;
        const coat = round(row / rows, angle);
        const [before, own] = [lobe(i, row + 1), lobe(i, row)];
        // Free edges hang back between those of the row before.
        const [from, to] = [row - 1 + 0.75 * coat * before, row + 0.75 * coat * own];
        // Pulled in at both ends, where a bent ring would leave the line.
        const edge = Math.min(1, row / 2, (rows - 1 - row) / 2);
        const t = placeOf(row * (1 - edge) + (from + (to - from) * along) * edge + along * (1 - edge));
        const [x, y] = section(t, angle);
        const lift = 1 + relief * height * (0.55 + 0.45 * (coat * own + 1 - coat));
        return spine.place(t, x * lift, y * lift);
      }));
    }
  }
  return loft(rings, spine.place(0, 0, 0), spine.place(1, 0, 0));
}

export interface Fan {
  /** Where each ray starts, from the first one at 0 to the last at 1. */
  readonly root: (v: number) => Vec3;
  /** From the root to the tip of the first ray, and of the last one. */
  readonly first: Vec3;
  readonly last: Vec3;
  /** How far the tips are bent away from straight rays. */
  readonly bow: Vec3;
  readonly rays: number;
  /** Half the thickness at the root. */
  readonly thick: number;
  /** Length of a ray over that between the first and the last, for a fork or a round edge. */
  readonly reach?: (v: number) => number;
  /** How far the sheet waves to either side at its edge. */
  readonly wave?: number;
}

/** Places from 0 to 1 that crowd into the rounded edge at 1, whose width is `edge`. */
const towardEdge = (count: number, edge: number) =>
  Array.from({ length: count + 1 }, (_, i) => (i <= count - 3 ? (i / (count - 3)) * (1 - edge) : 1 - edge * ([0.5, 0.14, 0][i - count + 2]!)));

/** A fin: a sheet spread between rays that stand out on both faces, with a rounded edge. */
export function fan({ root, first, last, bow, rays, thick, reach = () => 1, wave = 0 }: Fan, along = 16): TriangleMesh {
  const across = rays * 6 + 4;
  const outward = normalize(cross(first, last));
  const edge = (1.1 * thick) / Math.max(length(first), length(last));
  const us = towardEdge(along, edge);
  // Both sides of the fan have an edge too.
  const half = towardEdge(across / 2, edge * 1.6).map((v) => v / 2);
  const vs = [...half.map((v) => 0.5 - v).reverse(), ...half.slice(1).map((v) => 0.5 + v)];
  const middle = (i: number, j: number): Vec3 => {
    const [u, v] = [us[i]!, vs[j]!];
    const size = (length(first) * (1 - v) + length(last) * v) * reach(v);
    const ray = scale(normalize(add(scale(first, 1 - v), scale(last, v))), size * u);
    const ripple = scale(outward, wave * u * u * Math.sin(v * Math.PI * 3));
    return add(root(v), add(ray, add(scale(bow, u * u), ripple)));
  };
  const at = (i: number, j: number) => i * (across + 1) + j;
  const centres = Array.from({ length: (along + 1) * (across + 1) }, (_, n) => middle(Math.floor(n / (across + 1)), n % (across + 1)));
  const positions: number[] = centres.flat();
  // The two faces share their rim. `back` leads from a point of the front to the one behind it.
  const back = centres.map((_, n) => n);
  for (let i = 1; i < along; i++) for (let j = 1; j < across; j++) {
    const n = at(i, j);
    const normal = normalize(cross(sub(centres[at(i + 1, j)]!, centres[at(i - 1, j)]!), sub(centres[at(i, j + 1)]!, centres[at(i, j - 1)]!)));
    const [u, v] = [us[i]!, vs[j]!];
    const rim = quarter((1 - u) / edge) * quarter(Math.min(v, 1 - v) / (0.8 * edge));
    // Near the root the rays are too close together to stand out.
    const relief = 0.16 * Math.min(1, 2.5 * u);
    const reached = thick * (1 - 0.3 * u) * rim * (1 - relief + relief * Math.cos(2 * Math.PI * rays * v));
    positions.splice(n * 3, 3, ...add(centres[n]!, scale(normal, reached)));
    back[n] = positions.length / 3;
    positions.push(...add(centres[n]!, scale(normal, -reached)));
  }
  const indices: number[] = [];
  for (let i = 0; i < along; i++) for (let j = 0; j < across; j++) {
    const corners = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)] as const;
    // At a corner of the sheet the diagonal goes through the corner, or both faces would share a triangle.
    const turn = (i === 0) === (j === 0) && (i === along - 1) === (j === across - 1) ? 0 : 1;
    for (const [p, q, r] of turn ? [[1, 2, 3], [1, 3, 0]] as const : [[0, 1, 2], [0, 2, 3]] as const) {
      indices.push(corners[p], corners[q], corners[r], back[corners[p]]!, back[corners[r]]!, back[corners[q]]!);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

/** The same mesh somewhere else. `place` must not mirror it. */
export function move(mesh: TriangleMesh, place: (point: Vec3) => Vec3): TriangleMesh {
  const positions = mesh.positions.slice();
  for (let i = 0; i < positions.length; i += 3) positions.set(place([positions[i]!, positions[i + 1]!, positions[i + 2]!]), i);
  return { positions, indices: mesh.indices };
}

/** Turns around y, then tips the nose up, then sizes and moves. */
export function posed(turn: number, tip: number, size: number, at: Vec3): (point: Vec3) => Vec3 {
  const [ct, st, cp, sp] = [Math.cos(turn), Math.sin(turn), Math.cos(tip), Math.sin(tip)];
  return ([x, y, z]) => {
    const [forward, height] = [x * cp - y * sp, x * sp + y * cp];
    return add(at, scale([forward * ct + z * st, height, z * ct - forward * st], size));
  };
}
