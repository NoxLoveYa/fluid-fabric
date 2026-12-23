// Measurements that do not use the simulation's own bookkeeping.

/**
 * Number of points inside a closed triangle mesh, by ray parity along +x.
 * `positions` and `points` are vec4 arrays; `indices` holds three per triangle.
 */
export function countInside(positions: Float32Array, indices: Uint32Array, points: Float32Array, cell = 0.03): number {
  const buckets = new Map<number, number[]>();
  const key = (y: number, z: number) => Math.floor(y / cell) * 100003 + Math.floor(z / cell);
  for (let t = 0; t < indices.length; t += 3) {
    let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < 3; k++) {
      const y = positions[indices[t + k]! * 4 + 1]!;
      const z = positions[indices[t + k]! * 4 + 2]!;
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    for (let y = Math.floor(minY / cell); y <= Math.floor(maxY / cell); y++) {
      for (let z = Math.floor(minZ / cell); z <= Math.floor(maxZ / cell); z++) {
        const k = y * 100003 + z;
        const list = buckets.get(k);
        if (list) list.push(t);
        else buckets.set(k, [t]);
      }
    }
  }
  let inside = 0;
  for (let p = 0; p < points.length; p += 4) {
    // A tiny fixed offset keeps the ray off shared edges and vertices.
    const x = points[p]!;
    const y = points[p + 1]! + 1.3e-7;
    const z = points[p + 2]! + 0.7e-7;
    let crossings = 0;
    for (const t of buckets.get(key(y, z)) ?? []) {
      if (crossesPositiveX(positions, indices[t]! * 4, indices[t + 1]! * 4, indices[t + 2]! * 4, x, y, z)) crossings++;
    }
    if (crossings % 2 === 1) inside++;
  }
  return inside;
}

function crossesPositiveX(v: Float32Array, a: number, b: number, c: number, x: number, y: number, z: number): boolean {
  // Barycentric coordinates of the ray in the (y, z) projection.
  const aby = v[b + 1]! - v[a + 1]!, abz = v[b + 2]! - v[a + 2]!;
  const acy = v[c + 1]! - v[a + 1]!, acz = v[c + 2]! - v[a + 2]!;
  const det = aby * acz - abz * acy;
  if (Math.abs(det) < 1e-14) return false;
  const py = y - v[a + 1]!, pz = z - v[a + 2]!;
  const s = (py * acz - pz * acy) / det;
  const t = (aby * pz - abz * py) / det;
  if (s < 0 || t < 0 || s + t > 1) return false;
  return v[a]! + s * (v[b]! - v[a]!) + t * (v[c]! - v[a]!) > x;
}

/**
 * Density over rest density of every vec4 point, with the kernel (1 - q^2)^3 of radius 2.2 spacings.
 * Unlike the solver it counts every neighbour, not the first 48.
 */
export function densityRatios(points: Float32Array, spacing: number): Float32Array {
  const h = 2.2 * spacing;
  const weight = (r2: number) => (r2 < h * h ? (1 - r2 / (h * h)) ** 3 : 0);
  // Rest density: the same sum in a cubic lattice at the rest spacing.
  let rest = 0;
  for (let x = -2; x <= 2; x++) {
    for (let y = -2; y <= 2; y++) {
      for (let z = -2; z <= 2; z++) rest += weight((x * x + y * y + z * z) * spacing * spacing);
    }
  }
  const key = (x: number, y: number, z: number) => (x + 512) + 1024 * ((y + 512) + 1024 * (z + 512));
  const cells = new Map<number, number[]>();
  for (let p = 0; p < points.length; p += 4) {
    const k = key(Math.floor(points[p]! / h), Math.floor(points[p + 1]! / h), Math.floor(points[p + 2]! / h));
    const list = cells.get(k);
    if (list) list.push(p);
    else cells.set(k, [p]);
  }
  const ratios = new Float32Array(points.length / 4);
  for (let p = 0; p < points.length; p += 4) {
    const x = points[p]!, y = points[p + 1]!, z = points[p + 2]!;
    const cx = Math.floor(x / h), cy = Math.floor(y / h), cz = Math.floor(z / h);
    let density = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const q of cells.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
            density += weight((points[q]! - x) ** 2 + (points[q + 1]! - y) ** 2 + (points[q + 2]! - z) ** 2);
          }
        }
      }
    }
    ratios[p / 4] = density / rest;
  }
  return ratios;
}

/** Mean of max(0, density / rest density - 1) over the given ratios. */
export function meanCompression(densityRatios: ArrayLike<number>): number {
  if (densityRatios.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < densityRatios.length; i++) sum += Math.max(0, densityRatios[i]! - 1);
  return sum / densityRatios.length;
}

export function percentile(values: number[], share: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)]!;
}
