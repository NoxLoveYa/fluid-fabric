// The twisted torus knot: centre line and tube mesh.

import type { ObjectMeshData } from '../contracts/geometry';

export type Vec3 = [number, number, number];

export const TUBE_RADIUS = 0.138;
/** Scale that puts the outer side of the tube on the unit sphere. */
const SCALE = (1 - TUBE_RADIUS) / 1.5;

function knotPoint(t: number): Vec3 {
  const ring = (2 + Math.cos(3 * t)) / 2;
  return [SCALE * ring * Math.cos(2 * t), SCALE * ring * Math.sin(2 * t), (SCALE * Math.sin(3 * t)) / 2];
}

/** `count` points at equal arc length on the closed centre line, without a repeated last point. */
export function knotCentreLine(count: number): Vec3[] {
  const fine = 8192;
  const samples: Vec3[] = [];
  const cumulative = [0];
  for (let i = 0; i <= fine; i++) samples.push(knotPoint((i / fine) * 2 * Math.PI));
  for (let i = 1; i <= fine; i++) cumulative.push(cumulative[i - 1]! + length(sub(samples[i - 1]!, samples[i]!)));
  const points: Vec3[] = [];
  let segment = 0;
  for (let k = 0; k < count; k++) {
    const target = (k / count) * cumulative[fine]!;
    while (cumulative[segment + 1]! < target) segment++;
    const f = (target - cumulative[segment]!) / (cumulative[segment + 1]! - cumulative[segment]!);
    points.push(add(samples[segment]!, scale(sub(samples[segment + 1]!, samples[segment]!), f)));
  }
  return points;
}

/** Frames that do not twist, with the angle left over at the end spread along the whole loop. */
export function loopFrames(points: readonly Vec3[]): { normal: Vec3; binormal: Vec3 }[] {
  const n = points.length;
  const tangents = points.map((_, i) => normalize(sub(points[(i + 1) % n]!, points[(i + n - 1) % n]!)));
  const first = tangents[0]!;
  let normal = normalize(cross(Math.abs(first[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], first));
  const normals = tangents.map((t) => (normal = normalize(sub(normal, scale(t, dot(normal, t))))));
  const closing = normalize(sub(normal, scale(first, dot(normal, first))));
  const start = normals[0]!;
  const twist = Math.atan2(dot(cross(closing, start), first), dot(closing, start));
  return normals.map((value, i) => {
    const t = tangents[i]!;
    const angle = (twist * i) / n;
    const rotated = add(scale(value, Math.cos(angle)), scale(cross(t, value), Math.sin(angle)));
    return { normal: rotated, binormal: cross(t, rotated) };
  });
}

/** A closed tube without duplicated vertices. Triangles are wound so that they face outward. */
export function buildKnot(rings = 512, sides = 48): ObjectMeshData {
  const centres = knotCentreLine(rings);
  const frames = loopFrames(centres);
  const positions = new Float32Array(rings * sides * 3);
  const normals = new Float32Array(rings * sides * 3);
  const indices = new Uint32Array(rings * sides * 6);
  for (let j = 0; j < rings; j++) {
    const { normal, binormal } = frames[j]!;
    for (let i = 0; i < sides; i++) {
      const angle = (i / sides) * 2 * Math.PI;
      const out = add(scale(normal, Math.cos(angle)), scale(binormal, Math.sin(angle)));
      const vertex = j * sides + i;
      normals.set(out, vertex * 3);
      positions.set(add(centres[j]!, scale(out, TUBE_RADIUS)), vertex * 3);
      const right = j * sides + ((i + 1) % sides);
      const up = ((j + 1) % rings) * sides + i;
      const both = ((j + 1) % rings) * sides + ((i + 1) % sides);
      indices.set([vertex, right, both, vertex, both, up], vertex * 6);
    }
  }
  return {
    positions, normals, indices,
    topology: { kind: 'tube', centreLine: new Float32Array(centres.flat()), radius: TUBE_RADIUS },
  };
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: Vec3): Vec3 => scale(a, 1 / length(a));
