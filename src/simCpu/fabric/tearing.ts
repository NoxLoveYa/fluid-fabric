// Tearing, cutting and undo on the CPU: tear.wgsl, edit.wgsl and the bookkeeping of tearing/tearing.ts. How a fabric
// tears comes from tearing/character.ts, which the GPU uses too. No loose threads here.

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
import { random } from '../fluid/particles';
import { CURL, DEAD, FREE, OPEN, RUN, YOUNG, smoothstep, type FabricSolver } from './solver';

// The constants of tear.wgsl.
const SETTLED = 0.6;
const START = [0.04, 0.42] as const;
const FLANK = 0.6;
const SLOWEST = 0.2;
const HAUL = 0.6;
const PUSH = 0.1;
const DRAGGED = 0.7;
const GOING_HOME = 2.5;
const SEEN_START = 0.35;
const SEEN_RUN = -0.1;
const OUT_OF_SIGHT = -2.2;
// Not those of tear.wgsl (0.06, and a haul from 0.55 to 1.6): the long threads of the lite grid strain less beside a
// broken one. With these a pull tears about as large a share of the fabric as on High, and a far flick no more.
const FLAWS = 0.08;
const HAULS = [0.45, 1.35] as const;
// Cells of the lite grid are about three times as wide as on High, where the character was tuned. Its counts of threads
// and rings are scaled by that, so that a rip runs and the cloth comes loose about as far as there. `draw` is a share.
const WIDER = 3;
const GUIDE_LOSS = 0.7;
const GUIDE_BROKEN = 8;
const RUN_LENGTH = [0.1, 0.35] as const;
const RUN_MOST = 0.3;
// Cells of the lite grid are about four times as long along v as on High. So a rung every other row, not every third,
// and the hole where a ladder began is one row long, not five: else the hole is all that a short run shows.
const RUNG_EVERY = 2;
/** Rows that a ladder runs in a second, each way (tearing/tearing.ts). */
const RUN_SPEED = 80;
/** After an undo, fabric farther than this from its place is put back. */
const SNAGGED = 0.05;
const EDGES = 63;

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
  private timeScale = 1;
  private cuts: number[] = [];
  private freeing: Uint32Array | null = null;
  /** True while the pass over the cells may change something: after a break, and as long as something ages or falls. */
  private stale = false;
  private tick = 0;
  /** The counts of the stroke under way (tearing/shaders/grid.wgsl): broken threads, and 1 + their family. */
  private stroke = 0;
  private rip = 0;
  /** 0, or 1 + the vertex that the ladder of the stroke started at, and the rows of 256 that it has run each way. */
  private runFrom = 0;
  private runRows = 0;
  /** The thread that may start the rip of the stroke; -1 is none. */
  private proposed = -1;
  /** Share of the guide of a pull that the broken threads have taken, of 65536. */
  private loss = 0;
  /** Since the last report. `matured`: cells of a cut whose threads have finished giving way. */
  private news = { broken: 0, killed: 0, matured: 0, x: 0, y: 0, z: 0 };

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
  plan(type: FabricType, tearStrength: number, timeScale: number): void {
    this.character = TEAR_CHARACTERS[type];
    this.limits = tearLimits(tearStrength, this.character);
    this.rate = (255 * this.character.rate * timeScale) / TICK_RATE;
    this.timeScale = timeScale;
  }

  /** What the solver does with torn fabric. */
  solver(): { curl: number; shrink: number; draw: number } {
    return { curl: this.character.curl, shrink: this.character.shrink, draw: this.character.draw };
  }

  /** A tool went down: what it tears from here on is one undo step. */
  beginStroke(): void {
    const slot = this.history.begin();
    this.slots[slot]!.set(this.fabric.state);
    this.tornAt[slot] = this.torn;
    this.newStroke();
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
      // The hole shows at once, as a line; the threads across it give way over the next half second.
      state[v] = (state[v]! & ~CURL) | DEAD | YOUNG;
      this.news.broken++;
      this.countDeath(v);
      this.stale = true;
    }
    this.cuts = [];
    if (this.freeing) {
      for (let v = 0; v < this.fabric.count; v++) {
        // Its age starts at 0, in the bits that held how near a tear it was.
        if (this.freeing[v] && (state[v]! & FREE) === 0) state[v] = (state[v]! & 0x01ffffff) | FREE;
      }
      this.freeing = null;
      this.stale = true;
    }
    // No time passes here: nothing ages until the next tick.
    this.spread(0, 0);
    return true;
  }

  /** After the substeps of one tick. `released` and `spacingV` as in the params of the solver. */
  step(tools: readonly ToolUniform[], released: number, spacingV: number): void {
    this.tick++;
    const before = this.stroke;
    this.start();
    let pull = -1;
    for (const tool of tools) {
      if (tool.kind !== 'grab') continue;
      const g = tool.vertex * 4;
      pull = Math.max(pull, Math.hypot(...tool.centre.map((c, k) => c - this.fabric.anchor[g + k]!)));
    }
    this.fatigue(tools, pull, before, released, spacingV);
    this.pace(pull, spacingV);
    // A step of the age per tick of the fabric, so that slow motion slows it too.
    const step = Math.floor((this.tick + 1) * this.timeScale) - Math.floor(this.tick * this.timeScale);
    if (this.stale) this.spread(step, this.tick & 1);
  }

  /** What happened since the last call. Finds the pieces that are cut free. */
  report(): TearNews {
    const { broken, killed, matured, x, y, z } = this.news;
    const news: TearNews = {};
    if (broken > 0 && this.history.commit(this.history.serial)) news.depth = this.history.depth;
    if (killed > 0) news.torn = { cells: killed, position: [x / killed, y / killed, z / killed] };
    // A cut separates only when the threads across it have given way.
    if (broken > 0 || killed > 0 || matured > 0) this.freeing = freePieces(this.fabric.state, this.grid);
    this.news = { broken: 0, killed: 0, matured: 0, x: 0, y: 0, z: 0 };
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
    // The step may have begun after a piece came apart and before it was marked free.
    this.freeing = freePieces(state, this.grid);
    this.torn = this.tornAt[from]!;
    this.fabric.torn = this.torn > 0;
    this.stale = state.some((word) => word !== 0);
    return true;
  }

  reset(): void {
    this.fabric.state.fill(0);
    this.forget();
    this.history.clear();
    this.torn = 0;
    this.fabric.torn = false;
    this.stale = false;
  }

  private forget(): void {
    this.cuts = [];
    this.freeing = null;
    this.strokes.clear();
    this.newStroke();
    this.news = { broken: 0, killed: 0, matured: 0, x: 0, y: 0, z: 0 };
  }

  private newStroke(): void {
    this.stroke = 0;
    this.rip = 0;
    this.runFrom = 0;
    this.runRows = 0;
    this.proposed = -1;
    this.loss = 0;
    this.fabric.tearGuide = 1;
  }

  /** The `begin` kernel: the thread that starts the rip of the stroke, in nylon its ladder, and the guide of the pull. */
  private start(): void {
    if (this.proposed >= 0 && this.rip === 0) {
      const family = (this.proposed >>> 19) & 1;
      const v = this.proposed & 0x7ffff;
      this.rip = 1 + family;
      if (this.character.ladder) this.runFrom = 1 + v;
      // With nothing broken beside it, this thread would not pass for a part of the rip in `fatigue`: it breaks here.
      this.fabric.state[v] = this.fabric.state[v]! | (1 << family);
      this.stroke++;
      this.news.broken++;
      this.stale = true;
    }
    this.proposed = -1;
    // The guide of a pull lets go as threads break, over a few ticks.
    const want = Math.trunc(65536 * GUIDE_LOSS * Math.min(1, this.stroke / GUIDE_BROKEN));
    this.loss += Math.trunc((want - this.loss + 14 * Math.sign(want - this.loss)) / 15);
    this.fabric.tearGuide = 1 - this.loss / 65536;
  }

  /** The ladder of the stroke runs on while the fabric is pulled, the farther the longer the pull. */
  private pace(pull: number, spacingV: number): void {
    if (this.runFrom === 0 || pull < 0) return;
    const most = Math.min((RUN_LENGTH[0] + RUN_LENGTH[1] * pull) / spacingV, RUN_MOST * this.fabric.cellRows);
    const step = Math.round((256 * RUN_SPEED * this.timeScale) / TICK_RATE);
    const rows = Math.max(this.runRows, Math.min(Math.floor(most * 256), this.runRows + step));
    if (rows !== this.runRows) this.stale = true;
    this.runRows = rows;
  }

  private countDeath(v: number): void {
    const p = this.fabric.position;
    this.news.killed++;
    this.news.x += p[v * 4]!;
    this.news.y += p[v * 4 + 1]!;
    this.news.z += p[v * 4 + 2]!;
  }

  /** From 0 to 1, the `hash` of tearing/shaders/grid.wgsl. */
  private hash(a: number, b: number): number {
    return random((Math.imul(a, 2654435761) ^ Math.imul(b, 40503) ^ this.seed) >>> 0);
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

  /** From one place of the grid to another, the short way around. */
  private away(from: number, i: number, j: number): [number, number] {
    const { columns, rows, closedV } = this.fabric;
    let du = i - (from % columns);
    let dv = j - Math.floor(from / columns);
    if (du > columns / 2) du -= columns;
    if (du < -columns / 2) du += columns;
    if (closedV) {
      if (dv > rows / 2) dv -= rows;
      if (dv < -rows / 2) dv += rows;
    }
    return [du, dv];
  }

  /** Whether the cloth at a vertex faces the camera of every grab by more than `least` (tear.wgsl). */
  private seen(v: number, tools: readonly ToolUniform[], least: number): boolean {
    return tools.every(({ kind, eye }) => {
      if (kind !== 'grab' || !eye) return true;
      const [x, y, z] = this.fabric.homeNormal(v);
      return x * eye[0] + y * eye[1] + z * eye[2] > least;
    });
  }

  /** Under a grab, one rip starts on a flank of the tent, in the threads that run from the tip (tear.wgsl). */
  private mayStart(i: number, j: number, family: number, tools: readonly ToolUniform[], released: number, spacingV: number): boolean {
    const { anchor, rest } = this.fabric;
    for (const tool of tools) {
      if (tool.kind !== 'grab') continue;
      const pinched = tool.vertex;
      const g = pinched * 4;
      const pull = [0, 1, 2].map((k) => tool.centre[k]! - anchor[g + k]!);
      const [nx, ny, nz] = this.fabric.homeNormal(pinched);
      if (Math.hypot(...pull) < DRAGGED && pull[0]! * nx + pull[1]! * ny + pull[2]! * nz < -PUSH) return false;
      const [du, dv] = this.away(pinched, i, j);
      const u = du * rest[6 * pinched]!;
      const v = dv * spacingV;
      const far = Math.hypot(u, v);
      if (far < START[0] || far > START[1]) return false;
      if (this.character.ladder && family !== 0) return false;
      return Math.abs(family === 0 ? u : v) > FLANK * far && this.seen(this.vertexAt(i, j), tools, SEEN_START);
    }
    // No tool holds: a new rip may start, unless the fabric is on its way home.
    return released <= 0 || released >= GOING_HOME;
  }

  private fatigue(
    tools: readonly ToolUniform[], pull: number, before: number, released: number, spacingV: number,
  ): void {
    // The ladder is the whole rip of its stroke.
    if (this.runFrom !== 0) return;
    const { columns, count, rest, state, position, anchor } = this.fabric;
    const { limit: whole, carry: low, stop } = this.limits;
    const ragged = this.character.ragged, reach = this.character.reach / WIDER;
    const pulled = 1 + HAUL * smoothstep(HAULS[0], HAULS[1], pull);
    const carry = low + (stop - low) * Math.min(1, before / reach);
    const rip = this.rip;
    for (let v = 0; v < count; v++) {
      const word = state[v]!;
      // The rungs of a ladder are slack, and the threads of a fresh cut give way on their own.
      if ((word & (FREE | RUN | YOUNG)) !== 0) continue;
      const i = v % columns;
      const j = (v - i) / columns;
      let worst = 0;
      let broken = 0;
      for (let family = 0; family < 2; family++) {
        const bit = 1 << family;
        const restLength = rest[6 * v + family]!;
        const du = family === 0 ? 1 : 0;
        const dv = 1 - du;
        const other = this.vertexAt(i + du, j + dv);
        if ((word & bit) !== 0 || restLength <= 0 || other < 0 || (rip !== 0 && rip !== family + 1)) continue;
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
        if (beside || near) {
          if (!this.seen(v, tools, SEEN_RUN)) continue;
          limit = carry * (1 + ragged * flaw) * (beside ? 1 : 1.2);
        } else if (ratio <= limit || rip !== 0 || !this.mayStart(i, j, family, tools, released, spacingV)) continue;
        const excess = ratio / limit - 1;
        if (excess > worst) {
          worst = excess;
          broken = bit;
        }
      }
      if (broken === 0) continue;
      let damage = Math.max(0, Math.min(255, ((word >>> 8) & 255) + Math.floor((worst + SLOWEST) * this.rate + this.hash(v, this.tick))));
      let next = word;
      if (damage >= 255) {
        if (rip === 0) {
          // Which of the threads that give in this tick starts the rip is settled by a hash, not by their order.
          const key = Math.floor(this.hash(v, 307) * 2047) * 2 ** 20 + (broken >>> 1) * 2 ** 19 + v;
          this.proposed = Math.max(this.proposed, key);
        } else if ((i & 1) + 2 * (j & 1) === this.tick % 4) {
          // Only one of four colours may break in a tick, so that a rip is seen to run.
          next |= broken;
          damage = 160;
          this.stroke++;
          this.news.broken++;
          this.stale = true;
        }
      }
      state[v] = (next & ~0xff00) | (damage << 8);
    }
  }

  /** A run of fine knit drops its stitches: a strip three cells wide along v, in which every other row keeps a rung. */
  private ladder(v: number, start: number): void {
    const { columns, state } = this.fabric;
    const [du, dv] = this.away(start, v % columns, Math.floor(v / columns));
    // It runs farther one way than the other.
    const share = 0.35 + 0.5 * this.hash(start, 101);
    const reach = (this.runRows / 256) * ((dv > 0) === (this.hash(start, 103) < 0.5) ? 1 : share);
    const far = Math.abs(dv);
    if (reach <= 0 || far > reach) return;
    // A small round hole where it began, and a point at each end.
    let wide = far === 0 ? 2 : 1;
    if (far > reach - 2) wide = 0;
    if (Math.abs(du) > wide) return;
    const row = dv + 3000;
    const jitter = this.hash(start, Math.floor(row / RUNG_EVERY)) < 0.3 ? 1 : 0;
    state[v] = state[v]! | RUN;
    if (far > 0 && row % RUNG_EVERY === jitter) return;
    if ((state[v]! & DEAD) !== 0) return;
    state[v] = state[v]! | DEAD;
    this.news.broken++;
    this.countDeath(v);
  }

  /**
   * The `cells` and `derive` kernels: dead cells, and what the solver and the renderer make of them. `step` is what the
   * age of an open rim grows by, `fade` what the age of a free piece grows by.
   */
  private spread(step: number, fade: number): void {
    const { columns, cellRows, closedV, count, rest, state, position } = this.fabric;
    const hasCell = (j: number) => closedV || (j >= 0 && j < cellRows);
    let dead = 0;
    // Whether another pass with the same threads could still change something.
    let more = false;
    for (let v = 0; v < count; v++) {
      const i = v % columns;
      const j = (v - i) / columns;
      if (!hasCell(j)) continue;
      const before = state[v]!;
      if (this.runFrom !== 0) this.ladder(v, this.runFrom - 1);
      const word = state[v]!;
      // A free piece dies when it has fallen out of sight.
      if (word !== before || (word & (FREE | DEAD)) === FREE) more = true;
      if ((word & DEAD) === 0) {
        const borders = (word & 1) + ((word >>> 1) & 1) + (this.bitsAt(i, j + 1) & 1) + ((this.bitsAt(i + 1, j) >>> 1) & 1);
        const fallen = (word & FREE) !== 0 && position[v * 4 + 1]! < OUT_OF_SIGHT;
        if (borders < 2 && !fallen) continue;
        state[v] = word | DEAD;
        more = true;
        this.countDeath(v);
      }
      dead++;
    }
    this.torn = dead;
    this.fabric.torn = dead > 0;

    const isDead = (i: number, j: number) => hasCell(j) && (this.bitsAt(i, j) & DEAD) !== 0;
    // A cell is gone when it is dead and its threads have given way, or beyond the border of an open grid.
    const gone = (i: number, j: number) => !hasCell(j) || (this.bitsAt(i, j) & (DEAD | YOUNG)) === DEAD;
    const fall = this.character.ring * WIDER;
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
      let curl = (word & CURL) >>> 16;
      let upper = word >>> 25;
      let young = word & YOUNG;
      if ((word & FREE) !== 0) upper = Math.min(127, upper + fade);
      else if (open) upper = 127;
      else {
        const ring = Math.max(looseness(i - 1, j), looseness(i + 1, j), looseness(i, j - 1), looseness(i, j + 1), fall);
        upper = Math.max(upper, ring - fall);
      }
      if (open) {
        damage = 255;
        curl = Math.min(63, curl + step);
        if (young !== 0 && curl === 63) {
          young = 0;
          this.news.matured++;
        }
      }
      const next = (edges | (word & (DEAD | FREE | RUN)) | young | (open ? OPEN : 0) | (damage << 8) | (curl << 16)
        | (upper << 25)) >>> 0;
      // The ages of an open rim and of a free piece grow only on some ticks.
      if (next !== word || (open && curl < 63) || ((word & FREE) !== 0 && upper < 127)) more = true;
      state[v] = next;
    }
    this.stale = more;
  }
}
