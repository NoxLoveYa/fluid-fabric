// The nearest triangle of the fabric under a ray: src/sim/fabric/shaders/pick.wgsl on typed arrays.

import { readHit, type FabricHit, type PickRay } from '../../sim/fabric/picking';
import { DEAD, type FabricSolver } from './solver';

// The record that the report kernel writes, so that readHit of the GPU path reads it.
const record = new ArrayBuffer(32 * 4);
const values = new Float32Array(record);
const words = new Uint32Array(record);

export function pickFabric(fabric: FabricSolver, ray: PickRay): FabricHit | null {
  const { columns, rows, cellRows, state, position, anchor } = fabric;
  const places = ray.atRest ? anchor : position;
  const [ox, oy, oz] = ray.origin;
  const [dx, dy, dz] = ray.direction;
  let best = Infinity;
  let bestU = 0;
  let bestV = 0;
  const corners = [0, 0, 0];
  for (let cell = 0; cell < columns * cellRows; cell++) {
    // A hole lets a ray through to what is behind it.
    if (!ray.holes && (state[cell]! & DEAD) !== 0) continue;
    const i = cell % columns;
    const low = cell - i;
    const next = (i + 1) % columns;
    const high = (((cell - i) / columns + 1) % rows) * columns;
    for (let half = 0; half < 2; half++) {
      const b = half === 0 ? low + next : high + next;
      const c = half === 0 ? high + next : high + i;
      const a4 = cell * 4, b4 = b * 4, c4 = c * 4;
      const ax = places[a4]!, ay = places[a4 + 1]!, az = places[a4 + 2]!;
      const abx = places[b4]! - ax, aby = places[b4 + 1]! - ay, abz = places[b4 + 2]! - az;
      const acx = places[c4]! - ax, acy = places[c4 + 1]! - ay, acz = places[c4 + 2]! - az;
      const px = dy * acz - dz * acy, py = dz * acx - dx * acz, pz = dx * acy - dy * acx;
      const det = abx * px + aby * py + abz * pz;
      if (Math.abs(det) < 1e-12) continue;
      const tx = ox - ax, ty = oy - ay, tz = oz - az;
      const u = (tx * px + ty * py + tz * pz) / det;
      const qx = ty * abz - tz * aby, qy = tz * abx - tx * abz, qz = tx * aby - ty * abx;
      const v = (dx * qx + dy * qy + dz * qz) / det;
      // The small slack closes the cracks between neighbours.
      if (u < -1e-4 || v < -1e-4 || u + v > 1.0002) continue;
      const t = (acx * qx + acy * qy + acz * qz) / det;
      if (t <= 0 || t >= best) continue;
      best = t;
      bestU = u;
      bestV = v;
      corners[0] = cell;
      corners[1] = b;
      corners[2] = c;
    }
  }
  if (best === Infinity) return null;
  values[0] = best;
  values[1] = bestU;
  values[2] = bestV;
  corners.forEach((vertex, k) => {
    words[4 + k] = vertex;
    for (let c = 0; c < 3; c++) {
      values[8 + k * 4 + c] = position[vertex * 4 + c]!;
      values[20 + k * 4 + c] = anchor[vertex * 4 + c]!;
    }
  });
  return readHit(ray, values, words, 0, columns);
}
