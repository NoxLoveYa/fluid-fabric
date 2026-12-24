// An eastern dragon that rears up out of its own coil, in one flowing S from the tail to the head, with a pearl between
// its claws. The body is one scaled tube; the head and the legs are rounded volumes that flow into each other.

import type { ObjectMeshData } from '../../contracts/geometry';
import { ellipsoid, polygonise, rod, sculpt, type Field } from '../mesh/implicit';
import { merge, type TriangleMesh } from '../mesh/mesh';
import { ball, curved, limb, move, posed, scaledBody, Spine, type Knot } from '../mesh/sculpt';
import { add, cross, normalize, scale, type Vec3 } from '../mesh/vec3';
import { sleeveObject } from './revolve';

/** From the nape to the tail. The upper side is the back. */
const BODY: readonly Knot[] = [
  [0.52, 0.54, 0.04, 0.125, [-0.3, 1, 0]],
  [0.37, 0.52, 0.02, 0.14, [-0.5, 0.85, 0]],
  [0.23, 0.33, -0.01, 0.152, [-1, 0.3, 0]],
  [0.25, 0.05, -0.01, 0.168, [-1, -0.1, 0]],
  [0.24, -0.19, 0.03, 0.182, [-0.9, 0.4, 0]],
  [0.06, -0.32, 0.07, 0.187, [-0.2, 1, 0]],
  [-0.12, -0.16, 0.06, 0.183, [0.8, 0.55, 0]],
  [-0.23, 0.1, 0, 0.177, [0.8, 0.5, 0]],
  [-0.43, 0.24, -0.05, 0.168, [0, 1, 0]],
  [-0.62, 0.09, -0.06, 0.155, [-0.85, 0.5, 0]],
  [-0.69, -0.17, -0.02, 0.14, [-1, 0.2, 0]],
  [-0.84, -0.36, 0.05, 0.122, [-0.3, 1, 0]],
  [-1.02, -0.26, 0.11, 0.1, [0.5, 0.9, 0]],
  [-1.09, -0.01, 0.1, 0.08, [1, 0.1, 0]],
  [-1.01, 0.24, 0.05, 0.058, [0.9, -0.4, 0]],
];

/** The head points along x, with its middle at the skull. Both sides are the same, so `z` is the way out to either. */
function headField(): Field {
  const half = sculpt(
    ellipsoid([-0.01, 0.03, 0], [0.16, 0.115, 0.12]),
    [0.06, rod([0.06, 0.0, 0.02, 0.095], [0.31, -0.005, 0.03, 0.058])],
    [0.03, rod([0.3, 0.05, 0, 0.022], [0.08, 0.115, 0, 0.034])],
    [0.03, ellipsoid([0.345, 0.03, 0], [0.045, 0.045, 0.06])],
    [0.02, ellipsoid([0.342, 0.056, 0.042], [0.038, 0.032, 0.03])],
    [0.04, ellipsoid([0, -0.035, 0.085], [0.1, 0.08, 0.06])],
    [-0.03, ellipsoid([0.13, 0.066, 0.125], [0.062, 0.044, 0.045])],
    [0.018, rod(...curved([0.21, 0.066, 0.045, 0.02], [0.13, 0.128, 0.09, 0.035], [0.02, 0.152, 0.125, 0.034], [-0.09, 0.205, 0.15, 0.016]))],
    [0.014, rod(...curved([0.19, 0.045, 0.082, 0.012], [0.125, 0.014, 0.118, 0.016], [0.055, 0.045, 0.122, 0.012]))],
    [0.018, rod(...curved([0.365, -0.02, 0.012, 0.024], [0.335, -0.035, 0.058, 0.026], [0.22, -0.03, 0.082, 0.024], [0.1, -0.05, 0.102, 0.026], [0.02, -0.03, 0.125, 0.018]))],
    [0.03, rod([-0.03, -0.09, 0.05, 0.062], [0.12, -0.125, 0.045, 0.042], [0.27, -0.145, 0.02, 0.036])],
    [0.01, rod([0.1, -0.085, 0, 0.03], [0.28, -0.1, 0, 0.026])],
    [0.008, rod([0.31, -0.04, 0.048, 0.02], [0.318, -0.108, 0.05, 0.006])],
    [0.008, rod([0.255, -0.12, 0.042, 0.016], [0.258, -0.07, 0.05, 0.006])],
    [-0.014, ellipsoid([0.382, 0.06, 0.044], [0.026, 0.017, 0.017])],
  );
  return (x, y, z) => half(x, y, Math.abs(z));
}

/** Pairs, and single locks along the middle, in the space of the head. */
function headTrim(): TriangleMesh[] {
  const both = <T>(make: (z: number) => T) => [make(-1), make(1)];
  return [
    both((z) => ball([0.122, 0.07, 0.09 * z], 0.044, 16, 20)),
    // Horns with rings, swept back, each with a branch.
    ...both((z) => limb([
      [0.0, 0.1, 0.06 * z, 0.045], [-0.08, 0.18, 0.09 * z, 0.043], [-0.2, 0.205, 0.125 * z, 0.037], [-0.32, 0.185, 0.15 * z, 0.031], [-0.42, 0.215, 0.15 * z, 0.022],
    ], 40, 12, 1, 1, (t) => 1 + 0.08 * Math.sin(t * 60) * (1 - t))),
    ...both((z) => limb([[-0.15, 0.19, 0.11 * z, 0.032], [-0.2, 0.25, 0.14 * z, 0.029], [-0.28, 0.275, 0.14 * z, 0.021]], 16, 12)),
    // Ears.
    ...both((z) => limb([[-0.04, 0.05, 0.11 * z, 0.03, [0, 0.4, z]], [-0.13, 0.08, 0.19 * z, 0.045], [-0.22, 0.11, 0.235 * z, 0.02]], 16, 14, 1, 0.6,
      (_, angle) => 1 - 0.55 * Math.max(0, Math.sin(angle)) ** 6)),
    // Whiskers.
    ...both((z) => limb([
      [0.32, 0.015, 0.03 * z, 0.026], [0.28, -0.015, 0.135 * z, 0.026], [0.14, -0.06, 0.18 * z, 0.026], [0, -0.075, 0.2 * z, 0.025], [-0.1, -0.03, 0.22 * z, 0.023], [-0.17, -0.04, 0.25 * z, 0.015],
    ], 26, 8)),
    // Beard.
    limb([[0.24, -0.14, 0, 0.034, [1, 0, 0]], [0.19, -0.19, 0, 0.042], [0.11, -0.22, 0, 0.032], [0.04, -0.27, 0, 0.018]], 16, 10, 0.75, 1),
    // Mane, from the cheeks up over the nape.
    both((z) => MANE.map(([x, y, out, dx, dy, spread, size]) => lock([x, y, out * z], [dx, dy, spread * z], size))),
  ].flat(2);
}

const MANE: readonly (readonly [x: number, y: number, z: number, dx: number, dy: number, dz: number, size: number])[] = [
  [-0.02, -0.08, 0.08, -0.2, -0.13, 0.08, 0.06],
  [-0.06, -0.03, 0.1, -0.28, -0.07, 0.1, 0.066],
  [-0.09, 0.04, 0.09, -0.32, 0.03, 0.09, 0.066],
  [-0.06, 0.12, 0.09, -0.34, 0.07, 0.08, 0.08],
];

/** A flat, pointed lock of hair that swings out and curls at its tip. */
function lock(from: Vec3, way: Vec3, size: number): TriangleMesh {
  const across: Vec3 = [-way[1], way[0], 0];
  const at = (f: number, off: number): Vec3 => add(add(from, scale(way, f)), scale(across, off));
  return limb([
    [...at(0, 0), size, across], [...at(0.35, 0.12), size * 1.05], [...at(0.7, 0.02), size * 0.8], [...at(1, 0.14), size * 0.3],
  ], 14, 12, 0.6, 1, (_, angle) => 1 - 0.12 * Math.cos(angle) ** 2 * Math.cos(6 * angle));
}

const HEAD = posed(-0.42, -0.02, 1.5, [0.55, 0.57, 0.05]);

type Joint = readonly [x: number, y: number, z: number, radius: number];

/** A leg that flows out of the body and ends in a foot with claws. The toes point `ahead`, and the sole faces `down`. */
function leg(body: Spine, joints: readonly Joint[], ahead: Vec3, down: Vec3): TriangleMesh {
  const hip = joints[0]!;
  const foot = joints[joints.length - 1]!;
  const side = cross(ahead, down);
  const at = (forward: number, out: number, low: number, r: number): Joint => {
    const [x, y, z] = [0, 1, 2].map((k) => foot[k]! + ahead[k]! * forward + side[k]! * out + down[k]! * low) as Vec3;
    return [x, y, z, r];
  };
  const toes = [-0.07, 0, 0.07].flatMap((out) => [
    [0.03, rod(at(0, out * 0.5, 0, 0.04), at(0.075, out, -0.02, 0.038), at(0.12, out * 1.2, 0.015, 0.032))] as const,
    [0.006, rod(at(0.12, out * 1.2, 0.012, 0.026), at(0.155, out * 1.25, 0.028, 0.023), at(0.172, out * 1.25, 0.052, 0.017))] as const,
  ]);
  const near = Array.from({ length: 81 }, (_, i): Joint => [...body.place(i / 80, 0, 0), body.radius(i / 80) * 1.05])
    .filter((p) => Math.hypot(p[0] - hip[0], p[1] - hip[1], p[2] - hip[2]) < 0.4);
  const trunk = rod(...near);
  const bare = sculpt(rod(...joints), ...toes);
  // Widens where it meets the trunk, which gives a fillet without a second trunk.
  const field: Field = (x, y, z) => bare(x, y, z) - Math.max(0, 0.12 - Math.abs(trunk(x, y, z))) ** 2 / 0.48;
  const corner = (sign: number) => [0, 1, 2].map((k) =>
    sign * Math.max(...joints.map((j) => sign * j[k]! + j[3] + 0.06), sign * foot[k]! + 0.24)) as Vec3;
  return polygonise(field, corner(-1), corner(1), 0.0225);
}

export function buildDragon(): ObjectMeshData {
  const spine = new Spine(BODY);
  const body = scaledBody(spine, {
    around: 10, columns: 6, stretch: 1, relief: 0.13,
    round: (_, angle) => 1 - belly(angle),
    section: (t, angle) => {
      const r = spine.radius(t);
      return [0.94 * r * Math.cos(angle), r * Math.sin(angle) * (angle > Math.PI ? 0.94 : 1.03)];
    },
  });
  // Flames along the back, each leaning over the next.
  const crest = Array.from({ length: 24 }, (_, i) => {
    const t = 0.1 + 0.86 * (i / 23);
    const r = spine.radius(t);
    const size = 0.5 * r + 0.03;
    const at = (ahead: number, high: number, width: number): Knot => [...spine.place(t, 0, r + high * size, ahead * size), width * size, spine.up(t)];
    return limb([at(-0.7, -0.45, 0.7), at(0.1, 0.05, 0.72), at(0.9, 0.5, 0.5), at(1.6, 0.8, 0.2)], 11, 8, 0.55, 1);
  });
  // The flame at the end of the tail.
  const flames = ([
    [-1.01, 0.22, 0.05, 0.03, 0.32, 0.02, 0.066], [-1.01, 0.2, 0.05, 0.16, 0.2, 0.06, 0.058], [-1.01, 0.2, 0.05, -0.15, 0.22, 0, 0.058],
    [-1.01, 0.2, 0.05, 0, 0.24, 0.07, 0.055], [-1.01, 0.2, 0.05, 0, 0.24, -0.07, 0.055],
  ] as const).map(([x, y, z, dx, dy, dz, size]) => lock([x, y, z], [dx, dy, dz], size));
  const head = polygonise(headField(), [-0.22, -0.24, -0.22], [0.44, 0.26, 0.22], 0.0135);
  return sleeveObject(merge([
    body, ...crest, ...flames,
    ...[head, ...headTrim()].map((part) => move(part, HEAD)),
    // The pearl.
    ball([0.79, -0.075, 0.06], 0.14),
    leg(spine, [[0.17, -0.19, 0.12, 0.13], [0.02, -0.36, 0.27, 0.088], [0.16, -0.6, 0.26, 0.06]], normalize([0.95, 0, 0.3]), [0, -1, 0]),
    leg(spine, [[0.24, -0.13, -0.1, 0.125], [0.39, -0.33, -0.2, 0.085], [0.61, -0.27, -0.06, 0.055]], normalize([0.8, 0.2, 0.45]), normalize([0.3, -0.95, 0])),
    leg(spine, [[-0.65, -0.12, 0.08, 0.13], [-0.47, -0.3, 0.22, 0.088], [-0.61, -0.6, 0.22, 0.06]], normalize([0.95, 0, 0.3]), [0, -1, 0]),
    leg(spine, [[-0.65, -0.12, -0.1, 0.13], [-0.55, -0.33, -0.25, 0.088], [-0.7, -0.6, -0.24, 0.06]], normalize([0.95, 0, -0.3]), [0, -1, 0]),
  ]), 'x', 0.98);
}

/** 1 on the belly and 0 on the flanks and the back. */
function belly(angle: number): number {
  const off = Math.abs(angle - 1.5 * Math.PI);
  const t = Math.min(1, Math.max(0, (1.2 - off) / 0.35));
  return t * t * (3 - 2 * t);
}