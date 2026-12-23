// The signed distance of an object on a grid, built on the CPU. Distances are exact next to the surface and carried
// outward as closest points. The sign comes from flooding the outside, so models with holes work: they become a
// thin shell.

import { inspect, type TriangleMesh } from './mesh/mesh';
import { outerSurface } from './mesh/outer';

/** The field covers the cube from -HALF_EXTENT to HALF_EXTENT. */
export const HALF_EXTENT = 1.6;
/** Half thickness of the shell of an open surface, in voxels. */
const SHELL = 0.75;

export interface DistanceField {
  readonly resolution: number;
  /**
   * resolution^3 texels of (gradient x, y, z, signed distance), x running fastest. Texel i is at
   * -HALF_EXTENT + (i + 0.5) * voxel on each axis, as a 3D texture samples it.
   */
  readonly data: Float32Array;
}

export const voxelSize = (resolution: number) => (2 * HALF_EXTENT) / resolution;

/** `surface` is outerSurface(mesh), for a caller that needs it too. */
export function buildDistanceField(mesh: TriangleMesh, resolution: number, surface = outerSurface(mesh)): DistanceField {
  const squared = nearSurface(surface, resolution);
  propagate(squared, resolution);
  const outside = flood(blockedEdges(mesh, resolution), resolution);

  const count = resolution ** 3;
  const shell = inspect(mesh).closed ? 0 : SHELL * voxelSize(resolution);
  const data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const distance = Math.sqrt(squared.distance[i]!);
    data[i * 4 + 3] = (outside[i] ? distance : -distance) - shell;
  }
  gradients(data, resolution);
  return { resolution, data };
}

/** Trilinear sample of one channel: 0 to 2 are the gradient, 3 is the distance. Clamps to the cube. */
export function sampleField({ resolution, data }: DistanceField, x: number, y: number, z: number, channel = 3): number {
  const h = voxelSize(resolution);
  const last = resolution - 1;
  const gx = Math.min(last, Math.max(0, (x + HALF_EXTENT) / h - 0.5));
  const gy = Math.min(last, Math.max(0, (y + HALF_EXTENT) / h - 0.5));
  const gz = Math.min(last, Math.max(0, (z + HALF_EXTENT) / h - 0.5));
  const ix = Math.min(last - 1, Math.floor(gx));
  const iy = Math.min(last - 1, Math.floor(gy));
  const iz = Math.min(last - 1, Math.floor(gz));
  const fx = gx - ix;
  const fy = gy - iy;
  const fz = gz - iz;
  const at = ((iz * resolution + iy) * resolution + ix) * 4 + channel;
  const row = resolution * 4;
  const slice = row * resolution;
  const line = (o: number) => data[o]! + (data[o + 4]! - data[o]!) * fx;
  const low = line(at) + (line(at + row) - line(at)) * fy;
  const high = line(at + slice) + (line(at + slice + row) - line(at + slice)) * fy;
  return low + (high - low) * fz;
}

interface Closest {
  /** Squared distance of each voxel to its closest point found so far. */
  readonly distance: Float32Array;
  readonly point: Float32Array;
}

/** Exact closest points for the voxels within one and a half voxels of a triangle. */
function nearSurface({ positions, indices }: TriangleMesh, resolution: number): Closest {
  const h = voxelSize(resolution);
  const band = 1.5 * h;
  const distance = new Float32Array(resolution ** 3).fill(Infinity);
  const point = new Float32Array(resolution ** 3 * 3);
  const origin = -HALF_EXTENT + 0.5 * h;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]! * 3;
    const b = indices[t + 1]! * 3;
    const c = indices[t + 2]! * 3;
    const ax = positions[a]!, ay = positions[a + 1]!, az = positions[a + 2]!;
    const abx = positions[b]! - ax, aby = positions[b + 1]! - ay, abz = positions[b + 2]! - az;
    const acx = positions[c]! - ax, acy = positions[c + 1]! - ay, acz = positions[c + 2]! - az;
    let nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const size = Math.hypot(nx, ny, nz);
    if (size === 0) continue;
    nx /= size; ny /= size; nz /= size;
    const d00 = abx * abx + aby * aby + abz * abz;
    const d01 = abx * acx + aby * acy + abz * acz;
    const d11 = acx * acx + acy * acy + acz * acz;
    const range = (p: number, u: number, v: number) => [
      Math.max(0, Math.ceil((p + Math.min(0, u, v) - band - origin) / h)),
      Math.min(resolution - 1, Math.floor((p + Math.max(0, u, v) + band - origin) / h)),
    ] as const;
    const [x0, x1] = range(ax, abx, acx);
    const [y0, y1] = range(ay, aby, acy);
    const [z0, z1] = range(az, abz, acz);
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = origin + x * h - ax, py = origin + y * h - ay, pz = origin + z * h - az;
          if (Math.abs(px * nx + py * ny + pz * nz) > band) continue;
          // Barycentric coordinates of the projection, clamped to the triangle.
          const d1 = abx * px + aby * py + abz * pz;
          const d2 = acx * px + acy * py + acz * pz;
          const d3 = d1 - d00, d4 = d2 - d01;
          const d5 = d1 - d01, d6 = d2 - d11;
          let v: number;
          let w: number;
          const va = d3 * d6 - d5 * d4;
          const vb = d5 * d2 - d1 * d6;
          const vc = d1 * d4 - d3 * d2;
          if (d1 <= 0 && d2 <= 0) { v = 0; w = 0; }
          else if (d3 >= 0 && d4 <= d3) { v = 1; w = 0; }
          else if (d6 >= 0 && d5 <= d6) { v = 0; w = 1; }
          else if (vc <= 0 && d1 >= 0 && d3 <= 0) { v = d1 / (d1 - d3); w = 0; }
          else if (vb <= 0 && d2 >= 0 && d6 <= 0) { v = 0; w = d2 / (d2 - d6); }
          else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + d5 - d6); v = 1 - w; }
          else { const sum = va + vb + vc; v = vb / sum; w = vc / sum; }
          const qx = abx * v + acx * w, qy = aby * v + acy * w, qz = abz * v + acz * w;
          const squared = (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
          const at = (z * resolution + y) * resolution + x;
          if (squared >= distance[at]!) continue;
          distance[at] = squared;
          point[at * 3] = ax + qx;
          point[at * 3 + 1] = ay + qy;
          point[at * 3 + 2] = az + qz;
        }
      }
    }
  }
  return { distance, point };
}

/** Two sweeps in which every voxel takes over the closest point of a neighbour when that is nearer. */
function propagate({ distance, point }: Closest, resolution: number): void {
  const h = voxelSize(resolution);
  const origin = -HALF_EXTENT + 0.5 * h;
  // The thirteen neighbours that a sweep in x, then y, then z order has already visited, as (x, y, z) steps.
  const before: number[] = [];
  for (let z = -1; z <= 0; z++) {
    for (let y = -1; y <= (z === 0 ? 0 : 1); y++) {
      for (let x = -1; x <= (z === 0 && y === 0 ? -1 : 1); x++) before.push(x, y, z);
    }
  }
  const last = resolution - 1;
  for (const direction of [1, -1]) {
    const steps = Int32Array.from(before, (step) => step * direction);
    for (let k = 0; k <= last; k++) {
      const z = direction > 0 ? k : last - k;
      for (let j = 0; j <= last; j++) {
        const y = direction > 0 ? j : last - j;
        for (let i = 0; i <= last; i++) {
          const x = direction > 0 ? i : last - i;
          const at = (z * resolution + y) * resolution + x;
          const px = origin + x * h, py = origin + y * h, pz = origin + z * h;
          let best = distance[at]!;
          for (let n = 0; n < steps.length; n += 3) {
            const nx = x + steps[n]!, ny = y + steps[n + 1]!, nz = z + steps[n + 2]!;
            if (nx < 0 || ny < 0 || nz < 0 || nx > last || ny > last || nz > last) continue;
            const from = (nz * resolution + ny) * resolution + nx;
            if (distance[from] === Infinity) continue;
            const qx = px - point[from * 3]!, qy = py - point[from * 3 + 1]!, qz = pz - point[from * 3 + 2]!;
            const squared = qx * qx + qy * qy + qz * qz;
            if (squared >= best) continue;
            best = distance[at] = squared;
            point[at * 3] = point[from * 3]!;
            point[at * 3 + 1] = point[from * 3 + 1]!;
            point[at * 3 + 2] = point[from * 3 + 2]!;
          }
        }
      }
    }
  }
}

/** Bit k of a voxel is set when the surface passes between it and the next voxel along axis k. */
function blockedEdges({ positions, indices }: TriangleMesh, resolution: number): Uint8Array {
  const h = voxelSize(resolution);
  const origin = -HALF_EXTENT + 0.5 * h;
  const blocked = new Uint8Array(resolution ** 3);
  // A small shift keeps vertices and edges of symmetric models from lying exactly on grid lines.
  const shift = [1.7e-5, 2.9e-5, 2.3e-5];
  const corner = (t: number, k: number, axis: number) => positions[indices[t + k]! * 3 + axis]! + shift[axis]!;
  const stride = [1, resolution, resolution * resolution];
  for (let t = 0; t < indices.length; t += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      const au = corner(t, 0, u), av = corner(t, 0, v), aw = corner(t, 0, axis);
      const bu = corner(t, 1, u) - au, bv = corner(t, 1, v) - av, bw = corner(t, 1, axis) - aw;
      const cu = corner(t, 2, u) - au, cv = corner(t, 2, v) - av, cw = corner(t, 2, axis) - aw;
      const area = bu * cv - bv * cu;
      if (Math.abs(area) < 1e-14) continue;
      const u0 = Math.max(0, Math.ceil((au + Math.min(0, bu, cu) - origin) / h));
      const u1 = Math.min(resolution - 1, Math.floor((au + Math.max(0, bu, cu) - origin) / h));
      const v0 = Math.max(0, Math.ceil((av + Math.min(0, bv, cv) - origin) / h));
      const v1 = Math.min(resolution - 1, Math.floor((av + Math.max(0, bv, cv) - origin) / h));
      for (let j = v0; j <= v1; j++) {
        for (let i = u0; i <= u1; i++) {
          const pu = origin + i * h - au;
          const pv = origin + j * h - av;
          const s = (pu * cv - pv * cu) / area;
          const r = (bu * pv - bv * pu) / area;
          if (s < -1e-9 || r < -1e-9 || s + r > 1 + 1e-9) continue;
          const cell = Math.floor((aw + s * bw + r * cw - origin) / h);
          if (cell < 0 || cell >= resolution - 1) continue;
          blocked[i * stride[u]! + j * stride[v]! + cell * stride[axis]!]! |= 1 << axis;
        }
      }
    }
  }
  return blocked;
}

/** 1 for every voxel that can be reached from the faces of the cube without passing through the surface. */
function flood(blocked: Uint8Array, resolution: number): Uint8Array {
  const count = resolution ** 3;
  const outside = new Uint8Array(count);
  const stack = new Int32Array(count);
  let top = 0;
  const visit = (at: number) => {
    if (outside[at]) return;
    outside[at] = 1;
    stack[top++] = at;
  };
  const last = resolution - 1;
  for (let a = 0; a <= last; a++) {
    for (let b = 0; b <= last; b++) {
      for (const c of [0, last]) {
        visit((a * resolution + b) * resolution + c);
        visit((a * resolution + c) * resolution + b);
        visit((c * resolution + a) * resolution + b);
      }
    }
  }
  const strides = [1, resolution, resolution * resolution];
  while (top > 0) {
    const at = stack[--top]!;
    for (let axis = 0; axis < 3; axis++) {
      const stride = strides[axis]!;
      const along = Math.floor(at / stride) % resolution;
      if (along < last && !(blocked[at]! & (1 << axis))) visit(at + stride);
      if (along > 0 && !(blocked[at - stride]! & (1 << axis))) visit(at - stride);
    }
  }
  return outside;
}

/** Unit gradient from central differences of the distance, one-sided at the faces of the cube. */
function gradients(data: Float32Array, resolution: number): void {
  const last = resolution - 1;
  const row = resolution * 4;
  const slice = row * resolution;
  let at = 0;
  for (let z = 0; z <= last; z++) {
    for (let y = 0; y <= last; y++) {
      for (let x = 0; x <= last; x++, at += 4) {
        const distance = at + 3;
        const gx = (data[distance + (x < last ? 4 : 0)]! - data[distance - (x > 0 ? 4 : 0)]!) / (x > 0 && x < last ? 2 : 1);
        const gy = (data[distance + (y < last ? row : 0)]! - data[distance - (y > 0 ? row : 0)]!) / (y > 0 && y < last ? 2 : 1);
        const gz = (data[distance + (z < last ? slice : 0)]! - data[distance - (z > 0 ? slice : 0)]!) / (z > 0 && z < last ? 2 : 1);
        const size = Math.hypot(gx, gy, gz) || 1;
        data[at] = gx / size;
        data[at + 1] = gy / size;
        data[at + 2] = gz / size;
      }
    }
  }
}
