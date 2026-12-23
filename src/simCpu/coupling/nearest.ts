// The nearest point of the fabric (src/sim/coupling/triangles.wgsl and vertices.wgsl): two triangles to a cell, a hash
// of the vertices to find one that is near, and a walk over the grid from a vertex that was near before.

import type { FabricSolver } from '../fabric/solver';

/** Cells of the hash along each axis; it wraps, and is far wider than the scene. */
const TABLE = 32;

export class NearestFabric {
  /** Of the last `closest`: the cell, the place in it and the squared distance. */
  cell = 0;
  u = 0;
  v = 0;
  distance2 = 0;
  /** Of the last `triangle`: its corners, their weights, and the point and unit normal there. */
  readonly corner = new Int32Array(3);
  readonly weight = new Float64Array(3);
  readonly point = new Float64Array(3);
  readonly normal = new Float64Array(3);

  private readonly end = new Int32Array(TABLE ** 3);
  private readonly sorted: Int32Array;
  private readonly key: Int32Array;
  private size = 1;
  private built = false;
  /** Vertex normals, made when first asked for after a move of the fabric. */
  private readonly normals: Float64Array;
  private readonly stamps: Int32Array;
  private stamp = 1;
  private readonly bary = new Float64Array(3);
  private readonly columns: number;
  private readonly rows: number;
  private readonly cellRows: number;
  private readonly closed: boolean;
  /** By cell, the vertex at each corner: (i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1). The grid never changes. */
  private readonly corners: Int32Array;

  constructor(private readonly fabric: FabricSolver) {
    this.columns = fabric.columns;
    this.rows = fabric.rows;
    this.cellRows = fabric.cellRows;
    this.closed = fabric.closedV;
    this.sorted = new Int32Array(fabric.count);
    this.key = new Int32Array(fabric.count);
    this.normals = new Float64Array(fabric.count * 3);
    this.stamps = new Int32Array(fabric.count);
    this.corners = new Int32Array(this.columns * this.cellRows * 4);
    for (let cell = 0; cell < this.columns * this.cellRows; cell++) {
      const i = cell % this.columns;
      const j = (cell - i) / this.columns;
      this.corners.set(
        [this.vertexAt(i, j), this.vertexAt(i + 1, j), this.vertexAt(i + 1, j + 1), this.vertexAt(i, j + 1)], cell * 4,
      );
    }
  }

  /** The fabric has moved. `size` is the reach of a search. */
  moved(size: number): void {
    this.size = size;
    this.built = false;
    this.stamp++;
  }

  /** The nearest vertex in the 27 hash cells around the point, or -1. */
  search(x: number, y: number, z: number): number {
    if (!this.built) this.hash();
    const { end, sorted, size } = this;
    const p = this.fabric.position;
    const hx = Math.floor(x / size), hy = Math.floor(y / size), hz = Math.floor(z / size);
    let best = size * size;
    let vertex = -1;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cell = hashOf(hx + dx, hy + dy, hz + dz);
          for (let k = cell > 0 ? end[cell - 1]! : 0, to = end[cell]!; k < to; k++) {
            const v = sorted[k]!;
            const a = p[v * 4]! - x, b = p[v * 4 + 1]! - y, c = p[v * 4 + 2]! - z;
            const d = a * a + b * b + c * c;
            if (d < best) {
              best = d;
              vertex = v;
            }
          }
        }
      }
    }
    return vertex;
  }

  /** Walks over the grid from a known vertex to the nearest one. */
  walk(known: number, x: number, y: number, z: number): number {
    const { columns, rows, closed } = this;
    const p = this.fabric.position;
    let vertex = known;
    let a = p[vertex * 4]! - x, b = p[vertex * 4 + 1]! - y, c = p[vertex * 4 + 2]! - z;
    let best = a * a + b * b + c * c;
    for (let round = 0; round < 8; round++) {
      const at = vertex % columns;
      const row = (vertex - at) / columns;
      let next = vertex;
      for (let dy = -1; dy <= 1; dy++) {
        let r = row + dy;
        if (r < 0 || r >= rows) {
          if (!closed) continue;
          r = (r + rows) % rows;
        }
        for (let dx = -1; dx <= 1; dx++) {
          const u = r * columns + ((at + dx + columns) % columns);
          a = p[u * 4]! - x;
          b = p[u * 4 + 1]! - y;
          c = p[u * 4 + 2]! - z;
          const d = a * a + b * b + c * c;
          if (d < best) {
            best = d;
            next = u;
          }
        }
      }
      if (next === vertex) break;
      vertex = next;
    }
    return vertex;
  }

  /** The closest point of the eight triangles of the four cells around a vertex, into cell, u, v and distance2. */
  closest(vertex: number, x: number, y: number, z: number): void {
    const { columns, cellRows, closed, bary } = this;
    const at = vertex % columns;
    const row = (vertex - at) / columns;
    this.distance2 = Infinity;
    for (let dj = -1; dj <= 0; dj++) {
      for (let di = -1; di <= 0; di++) {
        const i = (at + di + columns) % columns;
        let j = row + dj;
        if (closed) j = (j + cellRows) % cellRows;
        else if (j < 0 || j >= cellRows) continue;
        const cell = j * columns + i;
        const a = this.corners[cell * 4]! * 4;
        const east = this.corners[cell * 4 + 1]! * 4;
        const far = this.corners[cell * 4 + 2]! * 4;
        const north = this.corners[cell * 4 + 3]! * 4;
        // The triangle below the diagonal of the cell, then the one above it.
        this.project(x, y, z, a, east, far);
        this.keep(x, y, z, a, east, far, cell, bary[1]! + bary[2]!, bary[2]!);
        this.project(x, y, z, a, far, north);
        this.keep(x, y, z, a, far, north, cell, bary[1]!, bary[1]! + bary[2]!);
      }
    }
  }

  /**
   * Whether the point is still right above the triangle it was at (twice the cell, one more above the diagonal) and
   * within the reach, which makes that the nearest place without a walk or a search. Sets cell, u, v and distance2.
   */
  stays(triangle: number, x: number, y: number, z: number, reach: number): boolean {
    const p = this.fabric.position;
    const cell = triangle >> 1;
    const upper = triangle & 1;
    const { corners } = this;
    const k = cell * 4 + upper;
    const a = corners[cell * 4]! * 4;
    const b = corners[k + 1]! * 4;
    const c = corners[k + 2]! * 4;
    const ax = p[a]!, ay = p[a + 1]!, az = p[a + 2]!;
    const abx = p[b]! - ax, aby = p[b + 1]! - ay, abz = p[b + 2]! - az;
    const acx = p[c]! - ax, acy = p[c + 1]! - ay, acz = p[c + 2]! - az;
    const apx = x - ax, apy = y - ay, apz = z - az;
    const bb = abx * abx + aby * aby + abz * abz;
    const bc = abx * acx + aby * acy + abz * acz;
    const cc = acx * acx + acy * acy + acz * acz;
    const pb = apx * abx + apy * aby + apz * abz;
    const pc = apx * acx + apy * acy + apz * acz;
    const share = 1 / (bb * cc - bc * bc);
    const wb = (cc * pb - bc * pc) * share;
    const wc = (bb * pc - bc * pb) * share;
    if (!(wb >= 0 && wc >= 0 && wb + wc <= 1)) return false;
    const distance2 = apx * apx + apy * apy + apz * apz - wb * pb - wc * pc;
    if (distance2 > reach * reach) return false;
    this.cell = cell;
    this.u = upper ? wb : wb + wc;
    this.v = upper ? wb + wc : wc;
    this.distance2 = distance2;
    return true;
  }

  /** The corners, weights, point and normal of a place in a cell. */
  triangle(cell: number, u: number, v: number): void {
    const { corner, weight, point, normal, normals } = this;
    const p = this.fabric.position;
    const { corners } = this;
    const k = cell * 4;
    corner[0] = corners[k]!;
    if (v <= u) {
      corner[1] = corners[k + 1]!;
      corner[2] = corners[k + 2]!;
      weight[0] = 1 - u;
      weight[1] = u - v;
      weight[2] = v;
    } else {
      corner[1] = corners[k + 2]!;
      corner[2] = corners[k + 3]!;
      weight[0] = 1 - v;
      weight[1] = u;
      weight[2] = v - u;
    }
    let px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0;
    for (let k = 0; k < 3; k++) {
      const c = corner[k]!;
      const w = weight[k]!;
      px += p[c * 4]! * w;
      py += p[c * 4 + 1]! * w;
      pz += p[c * 4 + 2]! * w;
      if (this.stamps[c] !== this.stamp) this.describe(c);
      nx += normals[c * 3]! * w;
      ny += normals[c * 3 + 1]! * w;
      nz += normals[c * 3 + 2]! * w;
    }
    const long = Math.max(Math.sqrt(nx * nx + ny * ny + nz * nz), 1e-12);
    point[0] = px;
    point[1] = py;
    point[2] = pz;
    normal[0] = nx / long;
    normal[1] = ny / long;
    normal[2] = nz / long;
  }

  /** A sleeve has an open border; a point that is beyond it does not touch the sleeve. */
  beyondBorder(
    cell: number, v: number, nx: number, ny: number, nz: number, ox: number, oy: number, oz: number, radius: number,
  ): boolean {
    if (this.closed) return false;
    const row = Math.floor(cell / this.columns);
    if (!((row === 0 && v < 1e-4) || (row === this.cellRows - 1 && v > 1 - 1e-4))) return false;
    const out = ox * nx + oy * ny + oz * nz;
    const x = ox - nx * out, y = oy - ny * out, z = oz - nz * out;
    return x * x + y * y + z * z > radius * radius;
  }

  /** The vertex at a column and row; around always wraps, along only on a tube. */
  vertexAt(column: number, row: number): number {
    const { columns, rows } = this;
    const r = this.closed ? (row + rows) % rows : row < 0 ? 0 : row >= rows ? rows - 1 : row;
    return r * columns + ((column + columns) % columns);
  }

  private hash(): void {
    const { end, sorted, key, size } = this;
    const p = this.fabric.position;
    const count = sorted.length;
    end.fill(0);
    for (let v = 0; v < count; v++) {
      const cell = hashOf(Math.floor(p[v * 4]! / size), Math.floor(p[v * 4 + 1]! / size), Math.floor(p[v * 4 + 2]! / size));
      key[v] = cell;
      end[cell] = end[cell]! + 1;
    }
    let sum = 0;
    for (let c = 0; c < end.length; c++) {
      const n = end[c]!;
      end[c] = sum;
      sum += n;
    }
    // After the scan the table holds cell starts; afterwards it holds cell ends.
    for (let v = 0; v < count; v++) {
      const cell = key[v]!;
      sorted[end[cell]!] = v;
      end[cell] = end[cell]! + 1;
    }
    this.built = true;
  }

  private describe(v: number): void {
    const { columns, normals } = this;
    const p = this.fabric.position;
    const i = v % columns;
    const j = (v - i) / columns;
    const east = this.vertexAt(i + 1, j) * 4, west = this.vertexAt(i - 1, j) * 4;
    const north = this.vertexAt(i, j + 1) * 4, south = this.vertexAt(i, j - 1) * 4;
    const ux = p[east]! - p[west]!, uy = p[east + 1]! - p[west + 1]!, uz = p[east + 2]! - p[west + 2]!;
    const vx = p[north]! - p[south]!, vy = p[north + 1]! - p[south + 1]!, vz = p[north + 2]! - p[south + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const long = Math.max(Math.sqrt(nx * nx + ny * ny + nz * nz), 1e-12);
    normals[v * 3] = nx / long;
    normals[v * 3 + 1] = ny / long;
    normals[v * 3 + 2] = nz / long;
    this.stamps[v] = this.stamp;
  }

  private keep(
    x: number, y: number, z: number, a: number, b: number, c: number, cell: number, u: number, v: number,
  ): void {
    const p = this.fabric.position;
    const wa = this.bary[0]!, wb = this.bary[1]!, wc = this.bary[2]!;
    const dx = x - (p[a]! * wa + p[b]! * wb + p[c]! * wc);
    const dy = y - (p[a + 1]! * wa + p[b + 1]! * wb + p[c + 1]! * wc);
    const dz = z - (p[a + 2]! * wa + p[b + 2]! * wb + p[c + 2]! * wc);
    const d = dx * dx + dy * dy + dz * dz;
    if (d >= this.distance2) return;
    this.distance2 = d;
    this.cell = cell;
    this.u = u;
    this.v = v;
  }

  /** Barycentric coordinates of the closest point of a triangle (Ericson, Real-Time Collision Detection 5.1.5). */
  private project(x: number, y: number, z: number, a: number, b: number, c: number): void {
    const p = this.fabric.position;
    const ax = p[a]!, ay = p[a + 1]!, az = p[a + 2]!;
    const abx = p[b]! - ax, aby = p[b + 1]! - ay, abz = p[b + 2]! - az;
    const acx = p[c]! - ax, acy = p[c + 1]! - ay, acz = p[c + 2]! - az;
    const apx = x - ax, apy = y - ay, apz = z - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return this.weights(1, 0, 0);
    const bpx = x - p[b]!, bpy = y - p[b + 1]!, bpz = z - p[b + 2]!;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return this.weights(0, 1, 0);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      return this.weights(1 - v, v, 0);
    }
    const cpx = x - p[c]!, cpy = y - p[c + 1]!, cpz = z - p[c + 2]!;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return this.weights(0, 0, 1);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      return this.weights(1 - w, 0, w);
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      return this.weights(0, 1 - w, w);
    }
    const share = 1 / (va + vb + vc);
    this.weights(1 - (vb + vc) * share, vb * share, vc * share);
  }

  private weights(a: number, b: number, c: number): void {
    this.bary[0] = a;
    this.bary[1] = b;
    this.bary[2] = c;
  }
}

function hashOf(x: number, y: number, z: number): number {
  return (x & (TABLE - 1)) + TABLE * ((y & (TABLE - 1)) + TABLE * (z & (TABLE - 1)));
}
