// A koi that turns as it swims: a plump body under rows of scales, smooth head with its gill covers over the first of
// them, and long fins spread by their rays.

import type { ObjectMeshData } from '../../contracts/geometry';
import { ellipsoid, polygonise, rod, sculpt, type Field } from '../mesh/implicit';
import { merge, type TriangleMesh } from '../mesh/mesh';
import { ball, curved, fan, limb, move, posed, quarter, scaledBody, Spine, type Knot } from '../mesh/sculpt';
import { add, scale, type Vec3 } from '../mesh/vec3';
import { sleeveObject } from './revolve';

/** From inside the head to the root of the tail. The radius is half the height of the body. */
const BODY: readonly Knot[] = [
  [0.66, 0.02, 0.24, 0.17, [0, 1, 0]],
  [0.5, 0.05, 0.15, 0.235],
  [0.28, 0.095, 0.04, 0.3],
  [0.02, 0.12, -0.06, 0.32],
  [-0.24, 0.09, -0.1, 0.29],
  [-0.46, 0.01, -0.07, 0.23],
  [-0.62, -0.05, 0.02, 0.17],
  [-0.74, -0.06, 0.11, 0.135],
  [-0.83, -0.04, 0.17, 0.115],
  [-0.9, -0.04, 0.21, 0.06],
];

/** The head points along x. Both sides are the same, so `z` is the way out to either. */
function headField(): Field {
  const cover = ellipsoid([0.06, -0.01, 0], [0.3, 0.27, 0.4]);
  const half = sculpt(
    ellipsoid([-0.06, 0, 0], [0.33, 0.236, 0.19]),
    [0.12, ellipsoid([0.2, -0.045, 0], [0.14, 0.095, 0.1])],
    [0.05, ellipsoid([-0.06, -0.04, 0.09], [0.19, 0.16, 0.125])],
    // The edge of the gill covers, and the fold in front of it.
    [-0.022, (x, y, z) => -cover(x, y, z)],
    [-0.03, rod(...curved([0.01, 0.13, 0.19, 0.016], [-0.045, 0.03, 0.226, 0.018], [-0.03, -0.09, 0.212, 0.018], [0.05, -0.17, 0.15, 0.016]))],
    // Lips, with the mouth a little open between them.
    [0.02, rod(...curved([0.33, -0.03, 0, 0.032], [0.3, -0.046, 0.06, 0.03], [0.23, -0.09, 0.1, 0.022]))],
    [0.02, rod(...curved([0.295, -0.115, 0, 0.028], [0.27, -0.117, 0.05, 0.027], [0.22, -0.108, 0.092, 0.02]))],
    [-0.014, rod(...curved([0.36, -0.077, 0, 0.012], [0.305, -0.085, 0.06, 0.012], [0.235, -0.1, 0.105, 0.01]))],
    [0.02, rod(...ring([0.13, 0.048, 0.146], 0.062, 0.02))],
    [0.015, ellipsoid([0.235, 0.05, 0.06], [0.02, 0.016, 0.016])],
  );
  return (x, y, z) => half(x, y, Math.abs(z));
}

/** The rim around an eye that looks along z and a little ahead. */
function ring([x, y, z]: Vec3, size: number, thick: number) {
  return Array.from({ length: 17 }, (_, i) => {
    const angle = (i / 16) * 2 * Math.PI;
    return [x + size * Math.cos(angle), y + size * Math.sin(angle), z - 0.45 * size * Math.cos(angle), thick] as const;
  });
}

const HEAD = posed(-0.5, -0.06, 1.22, [0.6, 0.04, 0.2]);

export function buildKoi(): ObjectMeshData {
  const spine = new Spine(BODY);
  const both = <T>(make: (z: number) => T) => [make(1), make(-1)];
  const body = scaledBody(spine, {
    around: 12, columns: 6, stretch: 0.9, relief: 0.16,
    round: () => 1,
    section: (t, angle) => {
      const r = spine.radius(t);
      return [r * (0.8 - 0.3 * t) * Math.cos(angle), r * Math.sin(angle)];
    },
  });
  const head: TriangleMesh[] = [
    polygonise(headField(), [-0.3, -0.27, -0.27], [0.39, 0.27, 0.27], 0.0137),
    ...both((z) => ball([0.132, 0.048, 0.134 * z], 0.055, 16, 20)),
    // Barbels.
    ...both((z) => limb([[0.25, -0.09, 0.07 * z, 0.026], [0.25, -0.15, 0.11 * z, 0.026], [0.2, -0.205, 0.125 * z, 0.022], [0.14, -0.215, 0.12 * z, 0.015]], 16, 10)),
  ];
  const line = (from: Vec3, to: Vec3) => (v: number): Vec3 => add(scale(from, 1 - v), scale(to, v));
  const fins = [
    // Back fin: high in front, then falling along the back.
    fan({ root: (v) => spine.place(0.28 + 0.42 * v, 0, spine.radius(0.28 + 0.42 * v) * 0.85), first: [-0.18, 0.24, 0], last: [-0.12, -0.05, 0.03], bow: [-0.13, 0, 0.02], rays: 11, thick: 0.045, reach: (v) => 1 + 0.55 * Math.sin(Math.PI * Math.min(1, 1.2 * v)), wave: 0.015 }),
    // Chest fins, swept back along the flanks.
    fan({ root: line([0.44, -0.06, 0.27], [0.38, -0.12, 0.25]), first: [-0.38, 0, 0.02], last: [-0.26, -0.21, 0], bow: [-0.12, 0, -0.03], rays: 7, thick: 0.048, reach: round, wave: 0.02 }),
    fan({ root: line([0.4, -0.12, -0.03], [0.46, -0.06, -0.03]), first: [-0.26, -0.21, -0.2], last: [-0.4, 0, -0.24], bow: [-0.12, 0, 0.03], rays: 7, thick: 0.048, reach: round, wave: 0.02 }),
    // Belly fins, and the one behind them.
    fan({ root: line([-0.12, -0.12, 0.06], [-0.2, -0.12, 0.05]), first: [-0.16, -0.2, 0.12], last: [-0.28, -0.1, 0.05], bow: [-0.1, 0.02, 0], rays: 5, thick: 0.042, reach: round }),
    fan({ root: line([-0.2, -0.12, -0.2], [-0.12, -0.12, -0.2]), first: [-0.28, -0.1, -0.05], last: [-0.16, -0.2, -0.12], bow: [-0.1, 0.02, 0], rays: 5, thick: 0.042, reach: round }),
    fan({ root: line([-0.42, -0.12, -0.06], [-0.56, -0.12, 0]), first: [-0.12, -0.2, 0.04], last: [-0.2, -0.08, 0.08], bow: [-0.08, 0.02, 0.03], rays: 5, thick: 0.042, reach: round }),
    // Tail.
    fan({ root: line([-0.79, 0.05, 0.15], [-0.79, -0.13, 0.15]), first: [-0.46, 0.4, 0.06], last: [-0.28, -0.4, 0.1], bow: [-0.16, 0, 0.1], rays: 15, thick: 0.056, reach: fork, wave: 0.07 }, 22),
  ];
  return sleeveObject(merge([body, ...head.map((part) => move(part, HEAD)), ...fins]), 'x', 0.98);
}

/** Rays of a round fin: the middle ones are the longest. */
function round(v: number): number {
  return 1 + 0.35 * Math.sin(Math.PI * v);
}

/** Rays of the tail: long at both edges, whose tips are round, and shorter in the middle. */
function fork(v: number): number {
  return (1.14 - 0.4 * Math.sin(Math.PI * v) ** 1.5) * (0.8 + 0.2 * quarter(Math.min(v, 1 - v) / 0.18));
}
