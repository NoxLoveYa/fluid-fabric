// Sampling and framing of centre lines.

import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec3';

/** `count` points at equal arc length on a closed polyline, starting at its first point, without a repeated last point. */
export function resampleLoop(points: readonly Vec3[], count: number): Vec3[] {
  const n = points.length;
  const cumulative = [0];
  for (let i = 1; i <= n; i++) cumulative.push(cumulative[i - 1]! + length(sub(points[i % n]!, points[i - 1]!)));
  let segment = 0;
  return Array.from({ length: count }, (_, k) => {
    const target = (k / count) * cumulative[n]!;
    while (cumulative[segment + 1]! < target) segment++;
    const f = (target - cumulative[segment]!) / (cumulative[segment + 1]! - cumulative[segment]!);
    return add(points[segment]!, scale(sub(points[(segment + 1) % n]!, points[segment]!), f));
  });
}

/** A unit vector at right angles to the unit vector t. */
export function anyNormal(t: Vec3): Vec3 {
  return normalize(cross(Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], t));
}

/** Carries the normal along the tangents without twisting it around them. */
export function transportNormals(tangents: readonly Vec3[]): Vec3[] {
  let normal = anyNormal(tangents[0]!);
  return tangents.map((t) => (normal = normalize(sub(normal, scale(t, dot(normal, t))))));
}

/** Frames of a closed loop that do not twist, with the angle left over at the end spread along the whole loop. */
export function loopFrames(points: readonly Vec3[]): { normal: Vec3; binormal: Vec3 }[] {
  const n = points.length;
  const tangents = points.map((_, i) => normalize(sub(points[(i + 1) % n]!, points[(i + n - 1) % n]!)));
  const first = tangents[0]!;
  const normals = transportNormals(tangents);
  const last = normals[n - 1]!;
  const closing = normalize(sub(last, scale(first, dot(last, first))));
  const start = normals[0]!;
  const twist = Math.atan2(dot(cross(closing, start), first), dot(closing, start));
  return normals.map((value, i) => {
    const t = tangents[i]!;
    const angle = (twist * i) / n;
    const rotated = add(scale(value, Math.cos(angle)), scale(cross(t, value), Math.sin(angle)));
    return { normal: rotated, binormal: cross(t, rotated) };
  });
}
