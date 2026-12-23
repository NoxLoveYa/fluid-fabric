// The render vertices, which repeat the seam, and the cell map: src/sim/fabric/shaders/output.wgsl on typed arrays.

import { CURL, DEAD, FREE, OPEN, YOUNG, age, type FabricSolver } from './solver';

export interface SurfaceArrays {
  /** (cells[0] + 1) * (cells[1] + 1) vec4 each, as FabricOutputs defines them. */
  readonly position: Float32Array;
  readonly normal: Float32Array;
  readonly tangent: Float32Array;
  readonly strain: Float32Array;
  /** cells[0] * cells[1] RGBA8: alive, damage. */
  readonly cellMap: Uint8Array;
}

/** Area of a triangle from its sides. */
function heron(a: number, b: number, c: number): number {
  const s = 0.5 * (a + b + c);
  return Math.sqrt(Math.max(s * (s - a) * (s - b) * (s - c), 0));
}

/** How much of a freshly cut cell is drawn (output.wgsl). */
const HAIRLINE = 0.25;

export class SurfaceWriter {
  /** Present and rest area of every cell. */
  private readonly now: Float64Array;
  private readonly before: Float64Array;

  constructor(private readonly fabric: FabricSolver) {
    this.now = new Float64Array(fabric.columns * fabric.cellRows);
    this.before = new Float64Array(this.now.length);
  }

  write(out: SurfaceArrays): void {
    const fabric = this.fabric;
    const { columns, cellRows: last, closedV: closed, position: p, rest, state } = fabric;
    this.areas();
    const stride = columns + 1;
    for (let id = 0; id < stride * (last + 1); id++) {
      const i = id % stride;
      const j = Math.floor(id / stride);
      const column = i % columns;
      const row = closed ? j % fabric.rows : j;
      const v = row * columns + column;
      const eastAt = row * columns + ((column + 1) % columns);
      const westAt = row * columns + ((column + columns - 1) % columns);
      const northAt = this.rowOf(j + 1) * columns + column;
      const southAt = this.rowOf(j - 1) * columns + column;
      // Across a broken thread lies the other side of a hole, which says nothing about the shape here.
      const east = (state[v]! & 1) === 0;
      const west = (state[westAt]! & 1) === 0;
      const north = (state[v]! & 2) === 0 && (closed || j < last);
      const south = (state[southAt]! & 2) === 0 && (closed || j > 0);
      const i4 = v * 4;
      const x = p[i4]!, y = p[i4 + 1]!, z = p[i4 + 2]!;
      const a = (east ? eastAt : v) * 4, b = (west ? westAt : v) * 4;
      const c = (north ? northAt : v) * 4, d = (south ? southAt : v) * 4;
      const ux = p[a]! - p[b]!, uy = p[a + 1]! - p[b + 1]!, uz = p[a + 2]! - p[b + 2]!;
      const vx = p[c]! - p[d]!, vy = p[c + 1]! - p[d + 1]!, vz = p[c + 2]! - p[d + 2]!;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
      // A vertex with both threads of a direction gone takes the normal of its rest side.
      if (length < 1e-12) [nx, ny, nz] = fabric.homeNormal(v);
      else {
        nx /= length;
        ny /= length;
        nz /= length;
      }
      const dot = nx * ux + ny * uy + nz * uz;
      let tx = ux - nx * dot, ty = uy - ny * dot, tz = uz - nz * dot;
      const tangent = Math.max(Math.sqrt(tx * tx + ty * ty + tz * tz), 1e-12);
      tx /= tangent;
      ty /= tangent;
      tz /= tangent;

      let alongU = 0, alongV = 0, sidesU = 0, sidesV = 0;
      if (east) {
        alongU += this.distance(a, i4) / rest[6 * v]!;
        sidesU++;
      }
      if (west) {
        alongU += this.distance(i4, b) / rest[6 * westAt]!;
        sidesU++;
      }
      if (north) {
        alongV += this.distance(c, i4) / rest[6 * v + 1]!;
        sidesV++;
      }
      if (south) {
        alongV += this.distance(i4, d) / rest[6 * southAt + 1]!;
        sidesV++;
      }

      let now = 0, before = 0;
      for (let dy = -1; dy <= 0; dy++) {
        if (!closed && (j + dy < 0 || j + dy >= last)) continue;
        const cell = ((j + dy + last) % last) * columns;
        const left = cell + ((column + columns - 1) % columns);
        now += this.now[left]! + this.now[cell + column]!;
        before += this.before[left]! + this.before[cell + column]!;
      }

      const du = Math.sqrt(ux * ux + uy * uy + uz * uz);
      const dv = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const cosine = (ux * vx + uy * vy + uz * vz) / Math.max(du * dv, 1e-12);
      const word = state[v]!;
      const damage = ((word >>> 8) & 255) / 255;
      const o = id * 4;
      out.position[o] = x;
      out.position[o + 1] = y;
      out.position[o + 2] = z;
      out.position[o + 3] = before > 0 ? now / Math.max(before, 1e-12) : 1;
      out.normal[o] = nx;
      out.normal[o + 1] = ny;
      out.normal[o + 2] = nz;
      out.normal[o + 3] = damage;
      out.tangent[o] = tx;
      out.tangent[o + 1] = ty;
      out.tangent[o + 2] = tz;
      out.tangent[o + 3] = ((word & CURL) >>> 16) / 63;
      out.strain[o] = sidesU > 0 ? alongU / sidesU : 1;
      out.strain[o + 1] = sidesV > 0 ? alongV / sidesV : 1;
      out.strain[o + 2] = Math.asin(Math.min(1, Math.max(-1, cosine)));
      out.strain[o + 3] = 0;
      if (i < columns && j < last) {
        const texel = (j * columns + i) * 4;
        let alive = (word & DEAD) !== 0 || this.besideBridge(i, j) ? 0 : 1;
        // A fresh cut is a hairline: the renderer draws less of a gone cell that is not quite gone.
        if ((word & (DEAD | YOUNG)) === (DEAD | YOUNG)) alive = HAIRLINE * Math.max(0, 1 - 2 * age(word));
        out.cellMap[texel] = Math.round(255 * alive);
        out.cellMap[texel + 1] = (word >>> 8) & 255;
        out.cellMap[texel + 2] = 0;
        out.cellMap[texel + 3] = 255;
      }
    }
  }

  private rowOf(j: number): number {
    const { rows, closedV } = this.fabric;
    return closedV ? (j + rows) % rows : Math.min(rows - 1, Math.max(0, j));
  }

  private distance(a: number, b: number): number {
    const p = this.fabric.position;
    const x = p[a]! - p[b]!, y = p[a + 1]! - p[b + 1]!, z = p[a + 2]! - p[b + 2]!;
    return Math.sqrt(x * x + y * y + z * z);
  }

  /** The area of each cell now and at rest; nothing for a dead one. */
  private areas(): void {
    const { columns, cellRows, position: p, rest, state } = this.fabric;
    for (let cell = 0; cell < columns * cellRows; cell++) {
      const i = cell % columns;
      const j = Math.floor(cell / columns);
      const next = (i + 1) % columns;
      const up = this.rowOf(j + 1) * columns;
      if ((state[cell]! & DEAD) !== 0) {
        this.now[cell] = this.before[cell] = 0;
        continue;
      }
      const east = j * columns + next;
      const a = cell * 4, b = east * 4, c = (up + next) * 4, d = (up + i) * 4;
      const gx = p[c]! - p[a]!, gy = p[c + 1]! - p[a + 1]!, gz = p[c + 2]! - p[a + 2]!;
      let now = 0;
      for (const [corner, sign] of [[b, 1], [d, -1]] as const) {
        const ex = p[corner]! - p[a]!, ey = p[corner + 1]! - p[a + 1]!, ez = p[corner + 2]! - p[a + 2]!;
        now += 0.5 * Math.hypot(sign * (ey * gz - ez * gy), sign * (ez * gx - ex * gz), sign * (ex * gy - ey * gx));
      }
      this.now[cell] = now;
      const diagonal = rest[6 * cell + 2]!;
      this.before[cell] = heron(rest[6 * cell]!, rest[6 * east + 1]!, diagonal)
        + heron(rest[6 * (up + i)]!, rest[6 * cell + 1]!, diagonal);
    }
  }

  /** A dead cell between a free piece and what stays is stretched as far as the piece has fallen. */
  private bridge(i: number, j: number): boolean {
    const { columns, cellRows, closedV, state } = this.fabric;
    if (!closedV && (j < 0 || j >= cellRows)) return false;
    const at = (x: number, y: number) => state[this.rowOf(y) * columns + ((x + columns) % columns)]!;
    const word = at(i, j);
    if ((word & DEAD) === 0) return false;
    return (((at(i + 1, j) ^ word) | (at(i, j + 1) ^ word) | (at(i + 1, j + 1) ^ word)) & FREE) !== 0;
  }

  /** The renderer draws a fringe into a dead neighbour of a live cell; beside a bridge it would be a long streak. */
  private besideBridge(i: number, j: number): boolean {
    const { columns, state } = this.fabric;
    const at = (x: number, y: number) => state[this.rowOf(y) * columns + (x % columns)]!;
    if (((at(i, j) | at(i + 1, j) | at(i, j + 1) | at(i + 1, j + 1)) & OPEN) === 0) return false;
    for (let y = -1; y <= 1; y++) {
      for (let x = -1; x <= 1; x++) {
        if (this.bridge(i + x, j + y)) return true;
      }
    }
    return false;
  }
}
