// The XPBD solver of src/sim/fabric/shaders/solver.wgsl on typed arrays: the same constraints, colours, tools and rules,
// one Gauss-Seidel pass per inner step. Its constants come from the same packParams as the uniform of the GPU.

import { HALF_EXTENT, voxelSize, type DistanceField } from '../../geometry/distanceField';
import { CONSTRAINT_OFFSETS, type FabricGrid } from '../../geometry/fabricGrid';
import type { ToolUniform } from '../../sim/fabric/params';
import { STATE_BITS } from '../../sim/fabric/tearing/pieces';
import { thinEnds } from './thinEnds';

const { dead: DEAD, open: OPEN, run: RUN, free: FREE } = STATE_BITS;
// The bits of fabricState that pieces.ts does not need, as in shaders/params.wgsl.
const CURL = 0x3f0000;
const YOUNG = 0x400000;

// The constants of solver.wgsl.
const CONE_POWER = 1.6;
const FIRM = 0.88;
const BEHIND = [0.02, 0.18] as const;
const FREE_FROM = 0.4;
const FREE_UNTIL = 2.5;
const LOST = 0.004;
const BACK = 0.001;
const HOMING = 6;
const SLACK = 0.94;
const GONE = -4;
/** How long after the last touch of the fluid a vertex counts as loaded, in seconds. */
const LOADED = 0.25;
/** A loaded vertex this far from its place is not merely sagging under the fluid. */
const SAG = 0.25;
const YIELD = 2.2;
const RUNG_SLACK = 1.7;
const RUNG_THIN = 0.3;
const PINCH_STEP = 0.001;
/** Friction of a held vertex: it slides along the object only as far as this many times the push out of it. */
const GRIP = 6;
/** How much farther out than the others a vertex at a thin end rests. */
const LIFT = 0.012;
/** The most that a vertex rests farther out for a thread that crosses an edge. */
const MOST_RAISED = 0.025;
// shortcut: one pass per tick over the 128 rows of a lite tube leaves its long threads so stiff that they bridge the
// inner side of every bend (0.12 off the knot at rest, more in a pull). On a closed tube the solver therefore takes
// some threads longer and corrects some only in part, per constraint family. Tune again if the lite grid or its
// iterations change.
const CLOSED_TUBE = { length: [0.96, 1.15, 1.05, 1.05, 0.96, 1.15], correction: [1, 0.25, 0.5, 0.5, 1, 0.25] };

export { CURL, DEAD, FREE, OPEN, RUN, YOUNG };

/** From 0 to 1 while the threads of a fresh cut give way, and 1 everywhere else. */
export function age(word: number): number {
  return (word & YOUNG) !== 0 ? ((word & CURL) >>> 16) / 63 : 1;
}

export function smoothstep(low: number, high: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

export class FabricSolver {
  /** Share of the guide of a pull that broken threads leave. */
  tearGuide = 1;
  /** True while cells are gone, set by tearing.ts. */
  torn = false;
  /** Vertices around, vertex rows and cell rows. */
  readonly columns: number;
  readonly rows: number;
  readonly cellRows: number;
  readonly closedV: boolean;
  readonly count: number;
  /** xyz and the inverse mass of each vertex. */
  readonly position: Float64Array;
  readonly previous: Float64Array;
  /** xyz of the place that a vertex is held to, and the anchor strength: 0 on a hem, negative while passing through. */
  readonly anchor: Float64Array;
  readonly rest: Float32Array;
  /** fabricState (docs/DATA-LAYOUTS.md), written by tearing.ts. */
  readonly state: Uint32Array;
  /** For the fluid: displacement over one substep, taken by the next inner step, and added share of weight. */
  readonly push: Float64Array;
  readonly weight: Float32Array;
  /** Inner steps for which a vertex still counts as loaded by the fluid. */
  private readonly loaded: Uint16Array;
  /** xyz of the normal of the object where each vertex last lay on it, and how much farther out it rests for now. */
  private readonly touched: Float64Array;
  private readonly raised: Float64Array;
  /** Both as they are at the rest place: the first steps of a vertex that is put back there go by them. */
  private readonly homeTouched: Float64Array;
  private readonly homeRaised: Float64Array;
  /** Vertices that the guard against NaN has put back. */
  bad = 0;

  /** From thinEnds: a 2 is kept from sliding off by friction, and a 2 or a 1 rests farther out. */
  private readonly ends: Uint8Array;
  private readonly field: DistanceField;
  /** The constraints in the order of the 12 batches. */
  private readonly from: Int32Array;
  private readonly to: Int32Array;
  private readonly length: Float64Array;
  private readonly family: Uint8Array;
  /** Share of its error that a constraint corrects, by family. */
  private readonly correction: readonly number[];
  /** Distance, then the normal times its length, at the last sampled place. */
  private readonly sample = new Float64Array(4);
  private followShare = 0;
  private followFirm = 0;

  constructor(grid: FabricGrid, field: DistanceField) {
    const [columns, cellRows] = grid.cells;
    const { rows, closedV, positions, rest } = grid;
    const count = columns * rows;
    this.columns = columns;
    this.rows = rows;
    this.cellRows = cellRows;
    this.closedV = closedV;
    this.count = count;
    this.field = field;
    this.ends = thinEnds(grid, field);
    this.rest = rest;
    this.position = new Float64Array(count * 4);
    this.previous = new Float64Array(count * 4);
    this.anchor = new Float64Array(count * 4);
    this.state = new Uint32Array(count);
    this.push = new Float64Array(count * 3);
    this.weight = new Float32Array(count);
    this.loaded = new Uint16Array(count);
    this.touched = new Float64Array(count * 3);
    this.raised = new Float64Array(count);
    this.homeTouched = new Float64Array(count * 3);
    this.homeRaised = new Float64Array(count);
    for (let v = 0; v < count; v++) {
      const row = Math.floor(v / columns);
      const share = !closedV && (row === 0 || row === rows - 1) ? 0 : 1;
      const at = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!, share];
      this.position.set(at, v * 4);
      this.anchor.set(at, v * 4);
      this.previous.set([at[0]!, at[1]!, at[2]!, 0], v * 4);
    }

    const from: number[] = [];
    const to: number[] = [];
    const length: number[] = [];
    const family: number[] = [];
    CONSTRAINT_OFFSETS.forEach(([du, dv], f) => {
      for (let colour = 0; colour < 2; colour++) {
        for (let v = 0; v < count; v++) {
          const x = v % columns;
          const y = Math.floor(v / columns);
          const own = f === 1 ? y & 1 : f === 4 ? (x >> 1) & 1 : f === 5 ? (y >> 1) & 1 : x & 1;
          const restLength = rest[6 * v + f]!;
          if (own !== colour || restLength <= 0) continue;
          from.push(v);
          to.push(((y + dv + rows) % rows) * columns + ((x + du + columns) % columns));
          length.push(closedV ? restLength * CLOSED_TUBE.length[f]! : restLength);
          family.push(f);
        }
      }
    });
    this.from = Int32Array.from(from);
    this.to = Int32Array.from(to);
    this.length = Float64Array.from(length);
    this.family = Uint8Array.from(family);
    this.correction = closedV ? CLOSED_TUBE.correction : [1, 1, 1, 1, 1, 1];
  }

  /** One inner step: integrate, the 12 batches and the object. `params` is packParams of this step. */
  step(params: Float32Array, tools: readonly ToolUniform[], iterations: number): void {
    this.integrate(params, tools, iterations);
    this.solve(params);
    // A tool moves the threads over the object, and the way home after it brings them back: only idle fabric grips.
    this.collide(params, tools.length === 0);
    // Read where the fabric rests after contact, for the next step: before it, the pull has drawn the vertices in.
    // Not on the closed tube: the knot has no sharp edge, and even a small rise there shifts where it tears.
    if (!this.closedV) this.raiseOverEdges(params[10]!);
  }

  /** Keeps the velocity when the inner step changes its length. */
  rescale(ratio: number): void {
    const { position: p, previous: q } = this;
    for (let i = 0; i < p.length; i += 4) {
      for (let k = i; k < i + 3; k++) q[k] = p[k]! - (p[k]! - q[k]!) * ratio;
    }
  }

  /** The shape that the fabric has settled into becomes the place that it is held to and returns to. */
  adopt(): void {
    const { position: p, previous, anchor, count } = this;
    for (let i = 0; i < count * 4; i += 4) {
      for (let k = i; k < i + 3; k++) anchor[k] = previous[k] = p[k]!;
      previous[i + 3] = 0;
    }
    this.homeTouched.set(this.touched);
    this.homeRaised.set(this.raised);
  }

  /** Puts every vertex back to its rest place, without velocity. */
  restore(): void {
    for (let v = 0; v < this.count; v++) this.sendHome(v);
    this.push.fill(0);
    this.loaded.fill(0);
  }

  /** Distance of a vertex from its rest place. */
  fromHome(v: number): number {
    const { position: p, anchor: a } = this;
    const i = v * 4;
    return Math.hypot(p[i]! - a[i]!, p[i + 1]! - a[i + 1]!, p[i + 2]! - a[i + 2]!);
  }

  sendHome(v: number): void {
    const { position: p, previous, anchor } = this;
    const i = v * 4;
    for (let k = i; k < i + 3; k++) p[k] = previous[k] = anchor[k]!;
    anchor[i + 3] = Math.abs(anchor[i + 3]!);
    for (let k = v * 3; k < v * 3 + 3; k++) this.touched[k] = this.homeTouched[k]!;
    this.raised[v] = this.homeRaised[v]!;
  }

  private integrate(params: Float32Array, tools: readonly ToolUniform[], iterations: number): void {
    const { position: p, previous: q, anchor: home, state, push, weight, count } = this;
    const gx = params[4]!, gy = params[5]!, gz = params[6]!;
    const damping = params[7]!;
    const limit = params[8]!;
    const anchorShare = params[9]!;
    const dt = params[15]!;
    const released = params[25]!;
    const { tearGuide, closedV } = this;
    const curl = params[28]!;
    const upright = Math.hypot(gx, gz) <= 0.01 * Math.abs(gy);
    // A tear unbalances the pull of the net, and with this one pass the anchors do not hold the rest of it as they do on
    // the GPU: it would slide off its place. So the whole cloth of a torn net stays homed for as long as no tool is at work.
    const homing = released > FREE_FROM && (released < FREE_UNTIL || this.torn)
      ? HOMING * smoothstep(FREE_FROM, FREE_FROM + 0.5, released) * dt : 0;

    const { loaded } = this;
    const stays = Math.min(65535, Math.floor(LOADED / dt));
    for (let v = 0; v < count; v++) {
      const i = v * 4;
      const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
      const hx = home[i]!, hy = home[i + 1]!, hz = home[i + 2]!;
      const strength = home[i + 3]!;
      const heavy = 1 + weight[v]!;
      // shortcut: with that one pass the threads of an open sleeve also stretch under their own weight, and it sags off a
      // sphere (0.11 at rest, 0.037 on the GPU). So its anchors carry that weight; a tilt, fluid and free pieces still move.
      const carried = closedV || (state[v]! & FREE) !== 0 ? 0 : 1;
      let sx = (x - q[i]!) * damping + gx * heavy;
      let sy = (y - q[i + 1]!) * damping + gy * (heavy - carried);
      let sz = (z - q[i + 2]!) * damping + gz * heavy;
      const o = v * 3;
      if (push[o] !== 0 || push[o + 1] !== 0 || push[o + 2] !== 0) loaded[v] = stays;
      else if (loaded[v]! > 0) loaded[v] = loaded[v]! - 1;
      sx += push[o]! / iterations;
      sy += push[o + 1]! / iterations;
      sz += push[o + 2]! / iterations;
      push[o] = push[o + 1] = push[o + 2] = 0;
      let nx = x, ny = y, nz = z;
      let mass = strength !== 0 ? 1 : 0;
      const word = state[v]!;
      const free = (word & FREE) !== 0;
      // Between two dropped rows of a ladder a vertex has no thread left and is not drawn. It keeps its place between
      // the rungs, or the gone cells around it would be drawn as long streaks.
      if (!free && (word & RUN) !== 0 && (word & 3) === 3) {
        this.between(v, mass);
        continue;
      }
      let loose = ((word >>> 25) / 127) * age(word);
      if (free) {
        loose = 1;
        if (y < GONE) mass = 0;
      }
      if (mass > 0) {
        for (let t = 0; t < tools.length; t++) {
          const tool = tools[t]!;
          if (tool.kind !== 'blow') continue;
          const [cx, cy, cz] = tool.centre;
          const [ax, ay, az] = tool.vector;
          const along = (x - cx) * ax + (y - cy) * ay + (z - cz) * az;
          if (along <= 0) continue;
          const width = tool.radius + 0.1 * along;
          const across = Math.hypot(x - cx - ax * along, y - cy - ay * along, z - cz - az * along) / width;
          const gain = tool.strength * Math.exp(-across * across) * dt * dt;
          sx += ax * gain;
          sy += ay * gain;
          sz += az * gain;
        }
        const moved = Math.sqrt(sx * sx + sy * sy + sz * sz);
        const clamp = moved > limit ? limit / moved : 1;
        const hold = free ? 0 : 1 - SLACK * loose;
        const back = Math.min(anchorShare * Math.abs(strength) * hold, 1);
        nx = x + sx * clamp;
        ny = y + sy * clamp;
        nz = z + sz * clamp;
        nx += (hx - nx) * back;
        ny += (hy - ny) * back;
        nz += (hz - nz) * back;
        if (!free && (word & OPEN) !== 0 && curl !== 0) {
          const [ox, oy, oz] = this.homeNormal(v);
          const out = (curl * ((word & CURL) >>> 16)) / 63;
          nx += ox * out;
          ny += oy * out;
          nz += oz * out;
        }
        for (let t = 0; t < tools.length; t++) {
          const tool = tools[t]!;
          if (tool.kind === 'grab') {
            const [cx, cy, cz] = tool.centre;
            if (v === tool.vertex) {
              // vector[0] is its share of the way of this frame; the second number catches up with a late pick.
              const most = Math.max(tool.vector[0], PINCH_STEP);
              const far = Math.hypot(cx - x, cy - y, cz - z);
              const share = far > most ? most / far : 1;
              nx = x + (cx - x) * share;
              ny = y + (cy - y) * share;
              nz = z + (cz - z) * share;
              mass = 0;
              continue;
            }
            const g = tool.vertex * 4;
            const px = home[g]!, py = home[g + 1]!, pz = home[g + 2]!;
            if (!this.cone(tool, v, params)) continue;
            // Only the height along the pull is guided. Sideways the threads are free to draw in.
            const ux = cx - px, uy = cy - py, uz = cz - pz;
            const long = Math.max(Math.sqrt(ux * ux + uy * uy + uz * uz), 1e-6);
            const ax = ux / long, ay = uy / long, az = uz / long;
            const follow = this.followShare;
            const along = (hx + ux * follow - nx) * ax + (hy + uy * follow - ny) * ay + (hz + uz * follow - nz) * az;
            const gain = along * this.followFirm * tearGuide * (1 - loose);
            nx += ax * gain;
            ny += ay * gain;
            nz += az * gain;
          } else if (tool.kind === 'poke') {
            const [cx, cy, cz] = tool.centre;
            const ax = nx - cx, ay = ny - cy, az = nz - cz;
            const l = Math.sqrt(ax * ax + ay * ay + az * az);
            const r = tool.radius;
            if (l >= r || Math.hypot(hx - cx, hy - cy, hz - cz) >= 2 * r) continue;
            const [dx, dy, dz] = l > 1e-6 ? [ax / l, ay / l, az / l] : tool.vector;
            nx = cx + dx * r;
            ny = cy + dy * r;
            nz = cz + dz * r;
          }
        }
        // A while after a release the whole fabric is taken home (solver.wgsl tells why).
        // Fabric that carries fluid sags, and is left to find its own shape unless it is too far out for that.
        if (homing > 0 && upright && loose === 0 && (word & 0xff00) === 0
          && (loaded[v] === 0 || Math.hypot(x - hx, y - hy, z - hz) > SAG)) {
          nx = x + (hx - x) * homing;
          ny = y + (hy - y) * homing;
          nz = z + (hz - z) * homing;
          mass = 0;
        }
        // Tools move the fabric no faster than it may move by itself.
        const dx = nx - x, dy = ny - y, dz = nz - z;
        const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (far > limit) {
          nx = x + (dx * limit) / far;
          ny = y + (dy * limit) / far;
          nz = z + (dz * limit) / far;
        }
      }
      if (!Number.isFinite(nx + ny + nz)) {
        this.bad++;
        this.sendHome(v);
        continue;
      }
      q[i] = x;
      q[i + 1] = y;
      q[i + 2] = z;
      p[i] = nx;
      p[i + 1] = ny;
      p[i + 2] = nz;
      p[i + 3] = mass;
    }
  }

  /** Half of the way from a bare vertex of a ladder to the middle of its neighbours along v. */
  private between(v: number, mass: number): void {
    const { position: p, previous: q, columns, count, closedV } = this;
    const below = closedV || v >= columns ? (v + count - columns) % count : v;
    const above = closedV || v + columns < count ? (v + columns) % count : v;
    const i = v * 4;
    for (let k = 0; k < 3; k++) p[i + k] = q[i + k] = 0.5 * p[i + k]! + 0.25 * (p[below * 4 + k]! + p[above * 4 + k]!);
    p[i + 3] = mass;
  }

  /**
   * The cone that a pull is guided into: how far vertex v follows the pinched one (followShare), and how firmly
   * (followFirm). False when v is outside of it.
   */
  private cone(tool: ToolUniform, v: number, params: Float32Array): boolean {
    const { anchor: home, columns, rows, closedV } = this;
    const i = v * 4;
    const g = tool.vertex * 4;
    const reach = tool.radius;
    const tip = tool.tip ?? 0;
    const dx = home[g]! - home[i]!, dy = home[g + 1]! - home[i + 1]!, dz = home[g + 2]! - home[i + 2]!;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const height = 1 - (Math.sqrt(distance * distance + tip * tip) - tip) / (Math.sqrt(reach * reach + tip * tip) - tip);
    if (!(height > 0)) return false;
    // Another strand of the object may be near in space but is far along the cloth, and does not follow.
    let apart = Math.abs(Math.floor(v / columns) - Math.floor(tool.vertex / columns));
    if (closedV) apart = Math.min(apart, rows - apart);
    const near = 1 - smoothstep(1, 1.6, (apart * params[24]!) / reach);
    // Fabric on the far side of the object, behind the picked point, would be taken into it.
    const [nx, ny, nz] = tool.normal ?? [0, 0, 0];
    const front = 1 - smoothstep(BEHIND[0], BEHIND[1], dx * nx + dy * ny + dz * nz);
    // The vertices next to the pinched one follow almost as it does, so that it does not stick out of the tip.
    const share = params[26]!;
    const firm = share + (1 - share) * smoothstep(FIRM, 1, height);
    this.followShare = height ** CONE_POWER;
    this.followFirm = firm * tool.strength * near * front * smoothstep(0, 0.5, height);
    return true;
  }

  /** The outward normal of the rest shape at a vertex. */
  homeNormal(v: number): readonly [number, number, number] {
    const { anchor: a, columns, rows, closedV } = this;
    const x = v % columns;
    const y = Math.floor(v / columns);
    const up = closedV ? (y + 1) % rows : Math.min(y + 1, rows - 1);
    const down = closedV ? (y + rows - 1) % rows : Math.max(y - 1, 0);
    const east = (y * columns + ((x + 1) % columns)) * 4;
    const west = (y * columns + ((x + columns - 1) % columns)) * 4;
    const north = (up * columns + x) * 4;
    const south = (down * columns + x) * 4;
    const ux = a[east]! - a[west]!, uy = a[east + 1]! - a[west + 1]!, uz = a[east + 2]! - a[west + 2]!;
    const vx = a[north]! - a[south]!, vy = a[north + 1]! - a[south + 1]!, vz = a[north + 2]! - a[south + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.max(Math.sqrt(nx * nx + ny * ny + nz * nz), 1e-12);
    return [nx / l, ny / l, nz / l];
  }

  private solve(params: Float32Array): void {
    const { position: p, state, from, to, length, family, correction } = this;
    const alpha = params[12]!;
    const alphas = [alpha, alpha, params[13]!, params[13]!, params[14]!, params[14]!];
    const shrink = params[29]!;
    const draw = params[30]!;
    for (let c = 0; c < from.length; c++) {
      const v = from[c]!;
      const word = state[v]!;
      const f = family[c]!;
      if ((word & (1 << f)) !== 0) continue;
      // The rungs of a ladder bear neither shear nor bending around the object.
      if ((word & RUN) !== 0 && f >= 2 && f <= 4) continue;
      const u = to[c]!;
      let rest = length[c]!;
      // The threads of a torn rim draw in.
      if (((word | state[u]!) & OPEN) !== 0) rest *= 1 - shrink * Math.min(age(word), age(state[u]!));
      // Around a tear the cloth draws back, so that the hole gapes.
      if (((word | state[u]!) & FREE) === 0) rest *= 1 - (draw * Math.max(word >>> 25, state[u]! >>> 25)) / 127;
      // The threads across a fresh cut start at their length and stretch ever more, so that the slit is drawn open.
      if ((word & YOUNG) !== 0) rest *= 1 + YIELD * age(word) * age(word);
      if ((word & RUN) !== 0) {
        if (f === 0) rest *= RUNG_SLACK;
        // Between two cells of a ladder a rung is squeezed to a bar.
        const west = v % this.columns === 0 ? v + this.columns - 1 : v - 1;
        if (f === 1 && (state[west]! & RUN) !== 0) rest *= RUNG_THIN;
      }
      const i = v * 4;
      const j = u * 4;
      const wa = p[i + 3]!;
      const wb = p[j + 3]!;
      const weight = wa + wb;
      const dx = p[i]! - p[j]!, dy = p[i + 1]! - p[j + 1]!, dz = p[i + 2]! - p[j + 2]!;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (weight === 0 || l < 1e-7) continue;
      const s = (correction[f]! * (rest - l)) / (l * (weight + alphas[f]!));
      p[i] = p[i]! + dx * s * wa;
      p[i + 1] = p[i + 1]! + dy * s * wa;
      p[i + 2] = p[i + 2]! + dz * s * wa;
      p[j] = p[j]! - dx * s * wb;
      p[j + 1] = p[j + 1]! - dy * s * wb;
      p[j + 2] = p[j + 2]! - dz * s * wb;
    }
  }

  /**
   * The distance field at a place into `sample`: the normal times its length, then the distance. Only the channels from
   * `first` to before `end`.
   */
  private read(x: number, y: number, z: number, first: number, end = 4): void {
    const { resolution, data } = this.field;
    const h = voxelSize(resolution);
    const last = resolution - 1;
    const gx = Math.min(last, Math.max(0, (x + HALF_EXTENT) / h - 0.5));
    const gy = Math.min(last, Math.max(0, (y + HALF_EXTENT) / h - 0.5));
    const gz = Math.min(last, Math.max(0, (z + HALF_EXTENT) / h - 0.5));
    const ix = Math.min(last - 1, gx | 0);
    const iy = Math.min(last - 1, gy | 0);
    const iz = Math.min(last - 1, gz | 0);
    const fx = gx - ix, fy = gy - iy, fz = gz - iz;
    const row = resolution * 4;
    const slice = row * resolution;
    const at = ((iz * resolution + iy) * resolution + ix) * 4;
    for (let c = first; c < end; c++) {
      const o = at + c;
      const a = data[o]! + (data[o + 4]! - data[o]!) * fx;
      const b = data[o + row]! + (data[o + row + 4]! - data[o + row]!) * fx;
      const d = data[o + slice]! + (data[o + slice + 4]! - data[o + slice]!) * fx;
      const e = data[o + slice + row]! + (data[o + slice + row + 4]! - data[o + slice + row]!) * fx;
      const low = a + (b - a) * fy;
      this.sample[c] = low + (d + (e - d) * fy - low) * fz;
    }
  }

  /**
   * A thread that crosses a sharp edge runs under it although both its vertices are clear, and this grid is too coarse to
   * hide that (the GPU's is not). Where the normals at its ends say so, collide lets both rest farther out.
   */
  private raiseOverEdges(clear: number): void {
    const { position: p, state, touched, raised, columns, count } = this;
    // Half of the distance from the object covers a small sag, as on a round surface.
    const covered = clear / 2;
    raised.fill(0);
    for (let v = 0; v < count; v++) {
      const word = state[v]!;
      const east = v % columns === columns - 1 ? v + 1 - columns : v + 1;
      const up = v + columns < count ? columns : 0;
      // The sides of the drawn triangles: around, along and the diagonal, in the order of the bits of broken threads.
      for (let side = 0; side < 3; side++) {
        if ((word & (1 << side)) !== 0 || (side > 0 && up === 0)) continue;
        const u = side === 0 ? east : (side === 1 ? v : east) + up;
        const i = v * 4, j = u * 4, a = v * 3, b = u * 3;
        const ex = p[j]! - p[i]!, ey = p[j + 1]! - p[i + 1]!, ez = p[j + 2]! - p[i + 2]!;
        const falls = ex * touched[a]! + ey * touched[a + 1]! + ez * touched[a + 2]!;
        if (!(falls < -covered)) continue;
        const rises = ex * touched[b]! + ey * touched[b + 1]! + ez * touched[b + 2]!;
        // The sag is less than both, so most sides end here.
        if (!(rises > covered)) continue;
        // How far under its ends the thread runs where the tangent planes of the two ends meet it.
        const sag = (-falls * rises) / (rises - falls);
        // The ramp keeps a vertex from jumping.
        const rise = Math.min(sag, 3 * (sag - covered), MOST_RAISED);
        if (rise > raised[v]!) raised[v] = rise;
        if (rise > raised[u]!) raised[u] = rise;
      }
    }
  }

  /** Keeps the fabric at its distance from the object, with a little friction along it (collide of solver.wgsl). */
  private collide(params: Float32Array, grips: boolean): void {
    const { position: p, previous: q, anchor: home, state, sample, count } = this;
    const clear = params[10]!;
    const released = params[25]!;
    for (let v = 0; v < count; v++) {
      const i = v * 4;
      const strength = home[i + 3]!;
      if (strength === 0) continue;
      const word = state[v]!;
      const free = (word & FREE) !== 0;
      const offset = clear + Math.max(this.ends[v] === 0 ? 0 : LIFT, this.raised[v]!);
      // A free piece that has lain on the object for a while slips through it.
      if (free && word >>> 25 === 127) continue;
      const since = free ? 0 : released;
      const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
      // Most vertices need only the distance; the gradient is read for those that may be pushed or lost.
      this.read(x, y, z, 3);
      const distance = sample[3]!;
      const hx = home[i]!, hy = home[i + 1]!, hz = home[i + 2]!;
      // A loaded vertex that merely sags is kept out of the object like any other.
      const sags = this.loaded[v]! > 0 && Math.hypot(x - hx, y - hy, z - hz) <= SAG;
      const astray = !sags && strength < 0 && since > 0 && since < FREE_UNTIL && Math.hypot(x - hx, y - hy, z - hz) > BACK;
      if (!astray && !(distance < offset)) {
        home[i + 3] = Math.abs(strength);
        continue;
      }
      this.read(x, y, z, 0, 3);
      const long = Math.max(Math.sqrt(sample[0]! ** 2 + sample[1]! ** 2 + sample[2]! ** 2), 1e-6);
      const nx = sample[0]! / long, ny = sample[1]! / long, nz = sample[2]! / long;
      this.touched[v * 3] = nx;
      this.touched[v * 3 + 1] = ny;
      this.touched[v * 3 + 2] = nz;
      let lost = astray && (distance < 0 || (hx - x) * nx + (hy - y) * ny + (hz - z) * nz < 0);
      if (!lost && distance < offset) {
        let ex = x + nx * (offset - distance), ey = y + ny * (offset - distance), ez = z + nz * (offset - distance);
        // Judged from outside the object: the threads press a vertex into it on every step.
        const wx = hx - ex, wy = hy - ey, wz = hz - ez;
        const way = Math.sqrt(wx * wx + wy * wy + wz * wz);
        lost = !sags && since > FREE_FROM && since < FREE_UNTIL && way > LOST && wx * nx + wy * ny + wz * nz < -0.5 * way;
        if (!lost) {
          // Near the middle of a thin wall the interpolated field reads too far out, so one push can fall short.
          this.read(ex, ey, ez, 3);
          const left = sample[3]!;
          if (left < offset) {
            this.read(ex, ey, ez, 0, 3);
            const l = Math.max(Math.sqrt(sample[0]! ** 2 + sample[1]! ** 2 + sample[2]! ** 2), 1e-6);
            const more = (offset - left) / l;
            ex += sample[0]! * more;
            ey += sample[1]! * more;
            ez += sample[2]! * more;
          }
          // A torn rim has to draw back, so it slides freely.
          if (grips && this.ends[v] === 2 && p[i + 3] !== 0 && !free && (word & OPEN) === 0) {
            const mx = ex - q[i]!, my = ey - q[i + 1]!, mz = ez - q[i + 2]!;
            const away = mx * nx + my * ny + mz * nz;
            const tx = mx - nx * away, ty = my - ny * away, tz = mz - nz * away;
            const slide = Math.sqrt(tx * tx + ty * ty + tz * tz);
            const grip = GRIP * (offset - distance);
            // Only the slide away from home is held: a pulled vertex has to get back over the end.
            const share = tx * (ex - hx) + ty * (ey - hy) + tz * (ez - hz) <= 0 ? 0 : slide > grip ? grip / slide : 1;
            ex -= tx * share;
            ey -= ty * share;
            ez -= tz * share;
          }
          p[i] = ex;
          p[i + 1] = ey;
          p[i + 2] = ez;
          const dx = ex - q[i]!, dy = ey - q[i + 1]!, dz = ez - q[i + 2]!;
          const out = dx * nx + dy * ny + dz * nz;
          q[i] = q[i]! + (dx - nx * out) * 0.05;
          q[i + 1] = q[i + 1]! + (dy - ny * out) * 0.05;
          q[i + 2] = q[i + 2]! + (dz - nz * out) * 0.05;
        }
      }
      home[i + 3] = lost ? -Math.abs(strength) : Math.abs(strength);
    }
  }
}
