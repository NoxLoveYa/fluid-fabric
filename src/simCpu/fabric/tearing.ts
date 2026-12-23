// Tearing, cutting and undo on the CPU: tear.wgsl, edit.wgsl and the bookkeeping of tearing/tearing.ts. How a fabric
// tears comes from tearing/character.ts, which the GPU uses too.

import { TICK_RATE } from '../../contracts/quality';
import type { FabricType } from '../../contracts/settings';
import type { Vec3 } from '../../contracts/simulation';
import { PRETENSION, type FabricGrid } from '../../geometry/fabricGrid';
import type { ToolUniform } from '../../sim/fabric/params';
import type { FabricHit } from '../../sim/fabric/picking';
import { TEAR_CHARACTERS, tearLimits, type TearCharacter } from '../../sim/fabric/tearing/character';
import { cutCells, type CutGrid, type CutPoint } from '../../sim/fabric/tearing/cutPath';
import { SNAPSHOT_SLOTS, TearHistory } from '../../sim/fabric/tearing/history';
import { freePieces } from '../../sim/fabric/tearing/pieces';
import { DEAD, FREE, OPEN, smoothstep, type FabricSolver } from './solver';

// The constants of tear.wgsl.
const SETTLED = 0.6;
const FLAWS = 0.06;
const START = [0.04, 0.42] as const;
const FLANK = 0.6;
const SLOWEST = 0.2;
const HAUL = 0.6;
const HAULS = [0.55, 1.6] as const;
const PUSH = 0.1;
const DRAGGED = 0.7;
const GOING_HOME = 2.5;
const OUT_OF_SIGHT = -2.2;
const RING = 32;
/** After an undo, fabric farther than this from its place is put back. */
const SNAGGED = 0.05;
const EDGES = 63;
/** Share of the guide of a pull that is left once this many threads of the stroke are broken (tearing.ts). */
const GUIDE_LEFT = 0.3;
const GUIDE_BROKEN = 8;

/** What happened since the last report. */
export interface TearNews {
  torn?: { cells: number; position: Vec3 };
  depth?: number;
}

export class CpuTearing {
  /** Dead cells. */
  torn = 0;
  private readonly history = new TearHistory();
  private readonly slots: Uint32Array[];
  private readonly tornAt = new Array<number>(SNAPSHOT_SLOTS).fill(0);
  private readonly strokes = new Map<number, CutPoint>();
  private readonly cutGrid: CutGrid;
  private character: TearCharacter = TEAR_CHARACTERS.fishnet;
  private limits = tearLimits(0.45, TEAR_CHARACTERS.fishnet);
  /** Damage per tick at twice the limit. */
  private rate = 0;
  private cuts: number[] = [];
  private freeing: Uint32Array | null = null;
  /** True once a cell can be dead or open, so that the passes over the state are needed. */
  private damaged = false;
  private tick = 0;
  /** Threads that the rip of the stroke under way has broken, and 1 + their family. */
  private stroke = 0;
  private rip = 0;
  private broken = 0;
  private guide = 1;
  /** Since the last report. */
  private news = { broken: 0, killed: 0, x: 0, y: 0, z: 0 };

  constructor(private readonly fabric: FabricSolver, private readonly grid: FabricGrid, private readonly seed: number) {
    const [around, along] = grid.cells;
    this.cutGrid = {
      cells: grid.cells, closedV: grid.closedV,
      cellSize: [(grid.uvWorldSize[0] * PRETENSION) / around, (grid.uvWorldSize[1] * PRETENSION) / along],
    };
    this.slots = Array.from({ length: SNAPSHOT_SLOTS }, () => new Uint32Array(fabric.count));
  }

  get depth(): number {
    return this.history.depth;
  }

  /** The settings of the frame, before its ticks. */
  plan(type: FabricType, tearStrength: number, timeScale: number, seconds: number): void {
    this.character = TEAR_CHARACTERS[type];
    this.limits = tearLimits(tearStrength, this.character);
    this.rate = (255 * this.character.rate * timeScale) / TICK_RATE;
    const target = 1 - (1 - GUIDE_LEFT) * Math.min(1, this.broken / GUIDE_BROKEN);
    this.guide += (target - this.guide) * Math.min(1, seconds * 8);
  }

  /** What the solver does with torn fabric. */
  solver(): { guide: number; curl: number; shrink: number } {
    return { guide: this.guide, curl: this.character.curl, shrink: this.character.shrink };
  }

  /** A tool went down: what it tears from here on is one undo step. */
  beginStroke(): void {
    const slot = this.history.begin();
    this.slots[slot]!.set(this.fabric.state);
    this.tornAt[slot] = this.torn;
    this.broken = 0;
    this.guide = 1;
    this.stroke = 0;
    this.rip = 0;
  }

  /** A place that the cut tool of one stroke has passed. */
  cut(stroke: number, hit: FabricHit | null): void {
    if (!hit) return;
    const to: CutPoint = { at: hit.grid, position: hit.position };
    for (const cell of cutCells(this.strokes.get(stroke) ?? null, to, this.cutGrid)) this.cuts.push(cell);
    this.strokes.set(stroke, to);
  }

  /** Before the ticks of a frame: the cuts and the released pieces. True when the fabric has changed. */
  prepare(): boolean {
    const { state } = this.fabric;
    if (this.cuts.length === 0 && !this.freeing) return false;
    for (const v of this.cuts) {
      if ((state[v]! & DEAD) !== 0) continue;
      state[v] = state[v]! | DEAD;
      this.news.broken++;
      this.countDeath(v);
      this.damaged = true;
    }
    this.cuts = [];
    if (this.freeing) {
      for (let v = 0; v < this.fabric.count; v++) {
        // Its age starts at 0, in the bits that held how near a tear it was.
        if (this.freeing[v] && (state[v]! & FREE) === 0) state[v] = (state[v]! & 0x01ffffff) | FREE;
      }
      this.freeing = null;
      this.damaged = true;
    }
    this.tick++;
    this.spread();
    return true;
  }

  /** After the substeps of one tick. `released` and `spacingV` as in the params of the solver. */
  step(tools: readonly ToolUniform[], released: number, spacingV: number): void {
    this.tick++;
    this.fatigue(tools, released, spacingV);
    if (this.damaged) this.spread();
  }

  /** What happened since the last call. Finds the pieces that are cut free. */
  report(): TearNews {
    const { broken, killed, x, y, z } = this.news;
    const news: TearNews = {};
    if (broken > 0 && this.history.commit(this.history.serial)) news.depth = this.history.depth;
    if (killed > 0) news.torn = { cells: killed, position: [x / killed, y / killed, z / killed] };
    if (broken > 0 || killed > 0) this.freeing = freePieces(this.fabric.state, this.grid);
    this.news = { broken: 0, killed: 0, x: 0, y: 0, z: 0 };
    return news;
  }

  /** Takes back the last step. */
  undo(): boolean {
    const from = this.history.undo();
    if (from === null) return false;
    const { state, count } = this.fabric;
    // Torn fabric goes back to its rest place, so that the restored threads do not yank it there.
    for (let v = 0; v < count; v++) {
      if ((state[v]! & (OPEN | FREE)) !== 0 || state[v]! >>> 25 !== 0) this.fabric.sendHome(v);
    }
    state.set(this.slots[from]!);
    // An undo right after the release would leave fabric snagged for good: the tools are let go without a way home.
    for (let v = 0; v < count; v++) {
      if ((state[v]! & FREE) === 0 && this.fabric.fromHome(v) > SNAGGED) this.fabric.sendHome(v);
    }
    this.forget();
    this.torn = this.tornAt[from]!;
    this.damaged = state.some((word) => word !== 0);
    return true;
  }

  reset(): void {
    this.fabric.state.fill(0);
    this.forget();
    this.history.clear();
    this.torn = 0;
    this.damaged = false;
  }

  private forget(): void {
    this.cuts = [];
    this.freeing = null;
    this.strokes.clear();
    this.broken = 0;
    this.guide = 1;
    this.stroke = 0;
    this.rip = 0;
    this.news = { broken: 0, killed: 0, x: 0, y: 0, z: 0 };
  }

  private countDeath(v: number): void {
    const p = this.fabric.position;
    this.news.killed++;
    this.news.x += p[v * 4]!;
    this.news.y += p[v * 4 + 1]!;
    this.news.z += p[v * 4 + 2]!;
  }

  private hash(a: number, b: number): number {
    let n = (Math.imul(a, 2654435761) ^ Math.imul(b, 40503) ^ this.seed) >>> 0;
    n = (Math.imul(n, 747796405) + 2891336453) >>> 0;
    n = Math.imul((n >>> ((n >>> 28) + 4)) ^ n, 277803737) >>> 0;
    return ((n >>> 22) ^ n) / 4294967295;
  }

  /** The vertex at a place, or -1 beyond the border of an open grid. */
  private vertexAt(i: number, j: number): number {
    const { columns, rows, closedV } = this.fabric;
    if (closedV) j = (j + rows) % rows;
    else if (j < 0 || j >= rows) return -1;
    return j * columns + ((i + columns) % columns);
  }

  private bitsAt(i: number, j: number): number {
    const v = this.vertexAt(i, j);
    return v < 0 ? 0 : this.fabric.state[v]!;
  }

  private length(a: Float64Array, v: number, u: number): number {
    const i = v * 4, j = u * 4;
    const x = a[i]! - a[j]!, y = a[i + 1]! - a[j + 1]!, z = a[i + 2]! - a[j + 2]!;
    return Math.sqrt(x * x + y * y + z * z);
  }

  /** Under a grab, one rip starts on a flank of the tent, in the threads that run from the tip (tear.wgsl). */
  private mayStart(i: number, j: number, family: number, tools: readonly ToolUniform[], released: number, spacingV: number): boolean {
    const { columns, rows, closedV, anchor, rest } = this.fabric;
    for (const tool of tools) {
      if (tool.kind !== 'grab') continue;
      const pinched = tool.vertex;
      const g = pinched * 4;
      const pull = [0, 1, 2].map((k) => tool.centre[k]! - anchor[g + k]!);
      const [nx, ny, nz] = this.fabric.homeNormal(pinched);
      if (Math.hypot(...pull) < DRAGGED && pull[0]! * nx + pull[1]! * ny + pull[2]! * nz < -PUSH) return false;
      let du = i - (pinched % columns);
      let dv = j - Math.floor(pinched / columns);
      if (du > columns / 2) du -= columns;
      if (du < -columns / 2) du += columns;
      if (closedV) {
        if (dv > rows / 2) dv -= rows;
        if (dv < -rows / 2) dv += rows;
      }
      const u = du * rest[6 * pinched]!;
      const v = dv * spacingV;
      const far = Math.hypot(u, v);
      if (far < START[0] || far > START[1]) return false;
      if (this.character.ladder && family !== 0) return false;
      return Math.abs(family === 0 ? u : v) > FLANK * far;
    }
    // No tool holds: a new rip may start, unless the fabric is on its way home.
    return released <= 0 || released >= GOING_HOME;
  }

  private fatigue(tools: readonly ToolUniform[], released: number, spacingV: number): void {
    const { columns, count, rest, state, position, anchor } = this.fabric;
    const { limit: whole, carry: low, stop } = this.limits;
    const { ragged, reach } = this.character;
    let longest = 0;
    for (const tool of tools) {
      if (tool.kind !== 'grab') continue;
      const g = tool.vertex * 4;
      longest = Math.max(longest, Math.hypot(...tool.centre.map((c, k) => c - anchor[g + k]!)));
    }
    const pulled = 1 + HAUL * smoothstep(HAULS[0], HAULS[1], longest);
    for (let v = 0; v < count; v++) {
      const word = state[v]!;
      if ((word & FREE) !== 0) continue;
      const i = v % columns;
      const j = (v - i) / columns;
      const carry = low + (stop - low) * Math.min(1, this.stroke / reach);
      let worst = 0;
      let broken = 0;
      for (let family = 0; family < 2; family++) {
        const bit = 1 << family;
        const restLength = rest[6 * v + family]!;
        const du = family === 0 ? 1 : 0;
        const dv = 1 - du;
        const other = this.vertexAt(i + du, j + dv);
        if ((word & bit) !== 0 || restLength <= 0 || other < 0 || (this.rip !== 0 && this.rip !== family + 1)) continue;
        const measured = Math.max(restLength, SETTLED * this.length(anchor, other, v));
        const ratio = (pulled * this.length(position, other, v)) / measured;
        // No thread gives below this.
        if (ratio <= 0.9) continue;
        // The neighbouring threads of the same direction: the next ones of a slit that runs across them.
        const beside = ((this.bitsAt(i + dv, j + du) | this.bitsAt(i - dv, j - du)) & bit) !== 0;
        const near = ((this.bitsAt(i + 1, j + 1) | this.bitsAt(i - 1, j - 1) | this.bitsAt(i + 1, j - 1)
          | this.bitsAt(i - 1, j + 1)) & bit) !== 0;
        const flaw = this.hash(v, family) * 2 - 1;
        let limit = whole * (1 + FLAWS * flaw);
        if (beside || near) limit = carry * (1 + ragged * flaw) * (beside ? 1 : 1.2);
        else if (ratio <= limit || this.rip !== 0 || !this.mayStart(i, j, family, tools, released, spacingV)) continue;
        const excess = ratio / limit - 1;
        if (excess > worst) {
          worst = excess;
          broken = bit;
        }
      }
      if (broken === 0) continue;
      const damage = Math.min(255, ((word >>> 8) & 255) + Math.floor((worst + SLOWEST) * this.rate + this.hash(v, this.tick)));
      let next = word;
      let kept = damage;
      // Only one of four colours may break in a tick, so that a rip is seen to run.
      if (damage >= 255 && (i & 1) + 2 * (j & 1) === this.tick % 4) {
        // A vertex gets here only for the family of the rip, or for either while there is none.
        this.rip = broken === 1 ? 1 : 2;
        next |= broken;
        kept = 160;
        this.stroke++;
        this.broken++;
        this.news.broken++;
        this.damaged = true;
      }
      state[v] = (next & ~0xff00) | (kept << 8);
    }
  }

  /** The `cells` and `derive` kernels: dead cells, and what the solver and the renderer make of them. */
  private spread(): void {
    const { columns, cellRows, closedV, count, rest, state, position } = this.fabric;
    const hasCell = (j: number) => closedV || (j >= 0 && j < cellRows);
    let dead = 0;
    for (let v = 0; v < count; v++) {
      const i = v % columns;
      const j = (v - i) / columns;
      if (!hasCell(j)) continue;
      const word = state[v]!;
      if ((word & DEAD) === 0) {
        const borders = (word & 1) + ((word >>> 1) & 1) + (this.bitsAt(i, j + 1) & 1) + ((this.bitsAt(i + 1, j) >>> 1) & 1);
        const fallen = (word & FREE) !== 0 && position[v * 4 + 1]! < OUT_OF_SIGHT;
        if (borders < 2 && !fallen) continue;
        state[v] = word | DEAD;
        this.countDeath(v);
      }
      dead++;
    }
    this.torn = dead;

    const isDead = (i: number, j: number) => hasCell(j) && (this.bitsAt(i, j) & DEAD) !== 0;
    const gone = (i: number, j: number) => !hasCell(j) || (this.bitsAt(i, j) & DEAD) !== 0;
    const looseness = (i: number, j: number) => {
      const word = this.bitsAt(i, j);
      return (word & FREE) !== 0 ? 0 : word >>> 25;
    };
    for (let v = 0; v < count; v++) {
      const i = v % columns;
      const j = (v - i) / columns;
      const word = state[v]!;
      const here = gone(i, j);
      const below = gone(i, j - 1);
      const left = gone(i - 1, j);
      // No thread crosses a hole, and no bending spans a broken thread.
      let edges = word & EDGES;
      if (here && below) edges |= 1;
      if (here && left) edges |= 2;
      if (here) edges |= 4;
      if (below) edges |= 8;
      if (((edges | this.bitsAt(i + 1, j)) & 1) !== 0) edges |= 16;
      if (((edges | this.bitsAt(i, j + 1)) & 2) !== 0) edges |= 32;
      // The border rows of an open grid lack some constraints; those are not broken.
      for (let family = 0; family < 6; family++) {
        if (rest[6 * v + family]! <= 0) edges &= ~(1 << family);
      }

      const open = edges !== 0 || isDead(i, j) || isDead(i - 1, j) || isDead(i, j - 1) || isDead(i - 1, j - 1)
        || (this.bitsAt(i - 1, j) & 1) !== 0 || (this.bitsAt(i, j - 1) & 2) !== 0;

      let damage = (word >>> 8) & 255;
      let curl = (word >>> 16) & 255;
      let upper = word >>> 25;
      if ((word & FREE) !== 0) upper = Math.min(127, upper + (this.tick & 1));
      else if (open) upper = 127;
      else {
        const ring = Math.max(looseness(i - 1, j), looseness(i + 1, j), looseness(i, j - 1), looseness(i, j + 1), RING);
        upper = Math.max(upper, ring - RING);
      }
      if (open) {
        damage = 255;
        curl = Math.min(255, curl + 5);
      }
      state[v] = (edges | (word & (DEAD | FREE)) | (open ? OPEN : 0) | (damage << 8) | (curl << 16) | (upper << 25)) >>> 0;
    }
  }
}
