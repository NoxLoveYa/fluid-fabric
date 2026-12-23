// A balloon dog: one closed sausage per segment along a curved centre line. Segments meet at twists, where their
// radius drops to the neck of the balloon, which gives the crisp pinches.

import { QuadraticBezierCurve3, Vector3 } from 'three';
import type { ObjectMeshData } from '../../contracts/geometry';
import { transportNormals } from '../mesh/curve';
import { loft, merge, type TriangleMesh } from '../mesh/mesh';
import { add, cross, scale, type Vec3 } from '../mesh/vec3';
import { sleeveObject } from './revolve';

/** Radius of the twisted rubber between two segments. */
const NECK = 0.034;
/** A twisted end starts this far from its joint, so that the segments at one joint keep out of each other. */
const TWIST = 0.012;

interface Segment {
  readonly from: Vec3;
  /** Control point of the quadratic curve. Without it the segment is straight. */
  readonly bend?: Vec3;
  readonly to: Vec3;
  readonly radius: number;
  /** True when the far end is a free, rounded end and not a twist. */
  readonly open?: boolean;
}

const HEAD: Vec3 = [0.52, 0.34, 0];
const CHEST: Vec3 = [0.34, -0.1, 0];
const HIP: Vec3 = [-0.42, -0.1, 0];
const TAIL_TWIST: Vec3 = [-0.7, 0.3, 0];

const pair = (segment: (side: number) => Segment) => [segment(-1), segment(1)];
const SEGMENTS: readonly Segment[] = [
  // Nose, ears and neck.
  { from: HEAD, bend: [0.78, 0.37, 0], to: [1.04, 0.33, 0], radius: 0.125, open: true },
  ...pair((z) => ({ from: HEAD, bend: [0.55, 0.62, 0.24 * z], to: [0.34, 0.93, 0.19 * z], radius: 0.098, open: true })),
  { from: CHEST, to: HEAD, radius: 0.128 },
  // Body and the two pairs that carry it.
  { from: HIP, bend: [-0.04, -0.06, 0], to: CHEST, radius: 0.16 },
  ...pair((z) => ({ from: CHEST, bend: [0.45, -0.3, 0.3 * z], to: [0.5, -0.76, 0.2 * z], radius: 0.122, open: true })),
  ...pair((z) => ({ from: HIP, bend: [-0.45, -0.3, 0.3 * z], to: [-0.54, -0.76, 0.2 * z], radius: 0.122, open: true })),
  // Tail with its bubble.
  { from: HIP, bend: [-0.66, 0.02, 0], to: TAIL_TWIST, radius: 0.082 },
  { from: TAIL_TWIST, to: [-0.77, 0.59, 0], radius: 0.112, open: true },
];

export function buildBalloonDog(): ObjectMeshData {
  return sleeveObject(merge(SEGMENTS.map(sausage)), 'x', 0.98);
}

function sausage({ from, bend, to, radius, open }: Segment): TriangleMesh {
  const start = new Vector3(...from);
  const end = new Vector3(...to);
  const curve = new QuadraticBezierCurve3(start, bend ? new Vector3(...bend) : start.clone().lerp(end, 0.5), end);
  const length = curve.getLength();
  const radiusAt = (distance: number) => {
    // The bulge rises from the neck as a quarter ellipse, which meets the twist at a sharp angle.
    const twisted = (past: number) => NECK + (radius - NECK) * quarter((past - TWIST) / (radius * 0.85));
    const rounded = (left: number) => radius * quarter(left / radius);
    return Math.min(twisted(distance), open ? rounded(length - distance) : twisted(length - distance));
  };
  const rings = 56;
  const sides = 48;
  // Rings crowd toward both ends, where the radius changes fast.
  const stations = Array.from({ length: rings }, (_, j) => {
    const t = (j + (open ? 0.5 : 0)) / (open ? rings : rings - 1);
    return (length * (1 - Math.cos(Math.PI * t))) / 2;
  });
  const tangents = stations.map((s) => curve.getTangentAt(s / length).toArray());
  const normals = transportNormals(tangents);
  const centres = stations.map((s) => curve.getPointAt(s / length).toArray());
  const points = stations.map((s, j) => {
    const normal = normals[j]!;
    const binormal = cross(tangents[j]!, normal);
    const r = radiusAt(s);
    return Array.from({ length: sides }, (_, i) => {
      const angle = (i / sides) * 2 * Math.PI;
      return add(centres[j]!, add(scale(normal, r * Math.cos(angle)), scale(binormal, r * Math.sin(angle))));
    });
  });
  const first = add(centres[0]!, scale(tangents[0]!, -NECK * 0.4));
  const last = open ? to : add(centres[rings - 1]!, scale(tangents[rings - 1]!, NECK * 0.4));
  return loft(points, first, last);
}

/** 0 at x = 0, then a quarter circle up to 1 at x = 1. */
function quarter(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return Math.sqrt(t * (2 - t));
}
