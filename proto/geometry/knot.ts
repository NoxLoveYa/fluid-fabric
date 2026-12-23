// The twisted torus knot: centre line, tube mesh and signed distance field.

export type Vec3 = [number, number, number];

export const TUBE_RADIUS = 0.138;
/** Scale that puts the outer side of the tube on the unit sphere. */
const SCALE = (1 - TUBE_RADIUS) / 1.5;

export function knotPoint(t: number): Vec3 {
  const ring = (2 + Math.cos(3 * t)) / 2;
  return [SCALE * ring * Math.cos(2 * t), SCALE * ring * Math.sin(2 * t), (SCALE * Math.sin(3 * t)) / 2];
}

/** `count` points at equal arc length on the closed centre line, without a repeated last point. */
export function knotCentreLine(count: number): { points: Vec3[]; length: number } {
  const fine = 8192;
  const samples: Vec3[] = [];
  const cumulative = [0];
  for (let i = 0; i <= fine; i++) samples.push(knotPoint((i / fine) * 2 * Math.PI));
  for (let i = 1; i <= fine; i++) cumulative.push(cumulative[i - 1]! + distance(samples[i - 1]!, samples[i]!));
  const length = cumulative[fine]!;
  const points: Vec3[] = [];
  let segment = 0;
  for (let k = 0; k < count; k++) {
    const target = (k / count) * length;
    while (cumulative[segment + 1]! < target) segment++;
    const f = (target - cumulative[segment]!) / (cumulative[segment + 1]! - cumulative[segment]!);
    points.push(add(samples[segment]!, scale(sub(samples[segment + 1]!, samples[segment]!), f)));
  }
  return { points, length };
}

/** Frames that do not twist, with the angle left over at the end spread along the whole loop. */
export function loopFrames(points: Vec3[]): { normal: Vec3; binormal: Vec3 }[] {
  const n = points.length;
  const tangents = points.map((_, i) => normalize(sub(points[(i + 1) % n]!, points[(i + n - 1) % n]!)));
  const first = tangents[0]!;
  let normal = normalize(cross(Math.abs(first[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], first));
  const normals: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const t = tangents[i]!;
    normal = normalize(sub(normal, scale(t, dot(normal, t))));
    normals.push(normal);
  }
  const closing = normalize(sub(normal, scale(first, dot(normal, first))));
  const start = normals[0]!;
  const twist = Math.atan2(dot(cross(closing, start), first), dot(closing, start));
  return normals.map((value, i) => {
    const t = tangents[i]!;
    const side = cross(t, value);
    const angle = (twist * i) / n;
    const rotated = add(scale(value, Math.cos(angle)), scale(side, Math.sin(angle)));
    return { normal: rotated, binormal: cross(t, rotated) };
  });
}

export interface SdfData {
  readonly resolution: number;
  /** xyz is the gradient, w the distance. x runs fastest. */
  readonly data: Float32Array<ArrayBuffer>;
}

export const SDF_MIN = -1.6;
export const SDF_SIZE = 3.2;

/** Exact distance to the tube within a band around it, and a constant positive value further out. */
export function bakeKnotSdf(resolution: number, band = 0.2): SdfData {
  const data = new Float32Array(resolution ** 3 * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = band;
  const voxel = SDF_SIZE / resolution;
  const centre = (i: number) => SDF_MIN + (i + 0.5) * voxel;
  const { points } = knotCentreLine(1024);
  const reach = TUBE_RADIUS + band;
  for (let s = 0; s < points.length; s++) {
    const a = points[s]!;
    const ab = sub(points[(s + 1) % points.length]!, a);
    const lengthSquared = dot(ab, ab);
    const low = [0, 1, 2].map((k) => Math.max(0, Math.floor((Math.min(a[k]!, a[k]! + ab[k]!) - reach - SDF_MIN) / voxel)));
    const high = [0, 1, 2].map((k) => Math.min(resolution - 1, Math.ceil((Math.max(a[k]!, a[k]! + ab[k]!) + reach - SDF_MIN) / voxel)));
    for (let z = low[2]!; z <= high[2]!; z++) {
      for (let y = low[1]!; y <= high[1]!; y++) {
        for (let x = low[0]!; x <= high[0]!; x++) {
          const px = centre(x) - a[0];
          const py = centre(y) - a[1];
          const pz = centre(z) - a[2];
          const f = Math.min(1, Math.max(0, (px * ab[0] + py * ab[1] + pz * ab[2]) / lengthSquared));
          const dx = px - f * ab[0];
          const dy = py - f * ab[1];
          const dz = pz - f * ab[2];
          const toLine = Math.hypot(dx, dy, dz);
          const d = toLine - TUBE_RADIUS;
          const at = ((z * resolution + y) * resolution + x) * 4;
          if (d >= data[at + 3]!) continue;
          const inverse = toLine > 1e-9 ? 1 / toLine : 0;
          data.set([dx * inverse, dy * inverse, dz * inverse, d], at);
        }
      }
    }
  }
  return { resolution, data };
}

export function emptySdf(): SdfData {
  const data = new Float32Array(8 * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 1;
  return { resolution: 2, data };
}

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const normalize = (a: Vec3): Vec3 => scale(a, 1 / Math.hypot(a[0], a[1], a[2]));
