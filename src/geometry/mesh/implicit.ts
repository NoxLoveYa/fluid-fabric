// Turns a rounded body, given as a signed distance, into a mesh. Volumes flow into each other here without a seam, which
// lofted parts cannot do.

import type { Vec3 } from './vec3';
import type { TriangleMesh } from './mesh';

/** Distance to a surface, negative inside. */
export type Field = (x: number, y: number, z: number) => number;

/** The union of two distances, with a fillet about as wide as `k`. */
const soften = (a: number, b: number, k: number) => {
  const h = Math.max(0, k - Math.abs(a - b));
  return Math.min(a, b) - (h * h) / (4 * k);
};

export const ellipsoid = ([cx, cy, cz]: Vec3, [rx, ry, rz]: Vec3): Field => (x, y, z) => {
  const [a, b, c] = [(x - cx) / rx, (y - cy) / ry, (z - cz) / rz];
  const near = Math.hypot(a, b, c);
  return near < 1e-6 ? -Math.min(rx, ry, rz) : (near * (near - 1)) / Math.hypot(a / rx, b / ry, c / rz);
};

/** A bent rod through the points, each given as x, y, z and the radius there. */
export function rod(...points: readonly (readonly [number, number, number, number])[]): Field {
  const parts = points.slice(1).map(([x, y, z, r], i) => {
    const [ax, ay, az, ar] = points[i]!;
    const [dx, dy, dz] = [x - ax, y - ay, z - az];
    return { ax, ay, az, ar, dx, dy, dz, dr: r - ar, square: dx * dx + dy * dy + dz * dz };
  });
  return (x, y, z) => {
    let least = Infinity;
    for (const { ax, ay, az, ar, dx, dy, dz, dr, square } of parts) {
      const [px, py, pz] = [x - ax, y - ay, z - az];
      const t = Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / square));
      least = Math.min(least, Math.sqrt((px - dx * t) ** 2 + (py - dy * t) ** 2 + (pz - dz * t) ** 2) - ar - dr * t);
    }
    return least;
  };
}

/** Adds the parts one after the other, each with the width of its fillet. A negative width carves the part out. */
export function sculpt(first: Field, ...parts: readonly (readonly [width: number, part: Field])[]): Field {
  return (x, y, z) => {
    let d = first(x, y, z);
    for (const [k, part] of parts) d = k > 0 ? soften(d, part(x, y, z), k) : -soften(-d, part(x, y, z), -k);
    return d;
  };
}

/** Points of the lattice along one side of a block that is skipped when the surface is far from it. */
const BLOCK = 6;

/** The surface of the field inside the box, as quads of about the size `step`. The box must hold all of it. */
export function polygonise(field: Field, low: Vec3, high: Vec3, step: number): TriangleMesh {
  const [nx, ny, nz] = low.map((value, k) => Math.ceil((high[k]! - value) / step) + 1) as Vec3;
  const values = new Float32Array(nx * ny * nz);
  const [ox, oy, oz] = low;
  const reach = ((BLOCK * step) / 2) * Math.sqrt(3) * 1.4;
  for (let bz = 0; bz < nz; bz += BLOCK) for (let by = 0; by < ny; by += BLOCK) for (let bx = 0; bx < nx; bx += BLOCK) {
    const half = (BLOCK - 1) / 2;
    const middle = field(ox + (bx + half) * step, oy + (by + half) * step, oz + (bz + half) * step);
    const far = Math.abs(middle) > reach;
    for (let z = bz; z < Math.min(nz, bz + BLOCK); z++) for (let y = by; y < Math.min(ny, by + BLOCK); y++) for (let x = bx; x < Math.min(nx, bx + BLOCK); x++) {
      values[x + nx * (y + ny * z)] = far ? middle : field(ox + x * step, oy + y * step, oz + z * step);
    }
  }

  // One vertex in every cell that the surface passes through, in the middle of where it crosses the edges.
  const vertices = new Int32Array(values.length).fill(-1);
  const positions: number[] = [];
  const across = [1, nx, nx * ny] as const;
  const corners = Array.from({ length: 8 }, (_, c) => (c & 1) + (c >> 1 & 1) * nx + (c >> 2) * nx * ny);
  const edges = corners.flatMap((_, c) => [0, 1, 2].filter((axis) => !(c >> axis & 1)).map((axis) => [c, axis] as const));
  for (let z = 0; z + 1 < nz; z++) for (let y = 0; y + 1 < ny; y++) for (let x = 0; x + 1 < nx; x++) {
    const at = x + nx * (y + ny * z);
    let inside = 0;
    for (const corner of corners) if (values[at + corner]! < 0) inside++;
    if (inside === 0 || inside === 8) continue;
    const sum: Vec3 = [0, 0, 0];
    let crossings = 0;
    for (const [c, axis] of edges) {
      const [a, b] = [values[at + corners[c]!]!, values[at + corners[c]! + across[axis]]!];
      if (a < 0 === b < 0) continue;
      crossings++;
      for (let k = 0; k < 3; k++) sum[k]! += (c >> k & 1) + (k === axis ? a / (a - b) : 0);
    }
    let [px, py, pz] = [ox + (x + sum[0] / crossings) * step, oy + (y + sum[1] / crossings) * step, oz + (z + sum[2] / crossings) * step];
    // The middle lies a little inside a round form. One step along the slope puts it on the surface.
    const e = step / 4;
    const d = field(px, py, pz);
    const [gx, gy, gz] = [(field(px + e, py, pz) - d) / e, (field(px, py + e, pz) - d) / e, (field(px, py, pz + e) - d) / e];
    const move = Math.max(-step / 3, Math.min(step / 3, d)) / Math.max(0.25, gx * gx + gy * gy + gz * gz);
    [px, py, pz] = [px - gx * move, py - gy * move, pz - gz * move];
    vertices[at] = positions.length / 3;
    positions.push(px, py, pz);
  }

  const indices: number[] = [];
  const apart = (a: number, b: number) => Math.hypot(...[0, 1, 2].map((k) => positions[a * 3 + k]! - positions[b * 3 + k]!));
  for (let z = 1; z + 1 < nz; z++) for (let y = 1; y + 1 < ny; y++) for (let x = 1; x + 1 < nx; x++) {
    const at = x + nx * (y + ny * z);
    for (let axis = 0; axis < 3; axis++) {
      const inside = values[at]! < 0;
      if (inside === values[at + across[axis]!]! < 0) continue;
      const [u, v] = [across[(axis + 1) % 3]!, across[(axis + 2) % 3]!];
      const ring = [at - u - v, at - v, at, at - u].map((cell) => vertices[cell]!);
      const [a, b, c, d] = (inside ? ring : ring.reverse()) as [number, number, number, number];
      if (apart(a, c) < apart(b, d)) indices.push(a, b, c, a, c, d);
      else indices.push(b, c, d, b, d, a);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}
