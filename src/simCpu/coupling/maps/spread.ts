// The slow part of the maps (maps/spread.wgsl on the GPU): pigment wicks along the threads, the film creeps downhill,
// soaks in and dries. One strip of rows takes its turn in each tick. A pair of neighbours is worked out once, from the
// row or column below, and both sides change, so nothing is made or lost.

import { TIER_SPECS } from '../../../contracts/quality';
import type { FabricGrid } from '../../../geometry/fabricGrid';
import { ALL_MAPS, type CpuMaps, FIBRE_FULL, FLUID, lattice, NUMBERS, STAIN_FULL } from './maps';

/** The maps are spread and dried in this many strips of rows, one of them each tick (the GPU: 4). */
export const STRIPS = 16;
/** A film thinner than this stays where it is. */
const HOLDS = 0.0013;
/** Share of the film above that which creeps to the next texel of the GPU grid in one update. */
const CREEP = 0.22;

// The directions to the neighbour of a pair: along u, along v, and the two diagonals, which only a net has.
const EAST = 0;
const NORTH = 1;
const NORTH_EAST = 2;
const STEP_X = [1, 0, 1, -1] as const;
const STEP_Y = [0, 1, 1, 1] as const;

export class Spread {
  /** How well the fibres between a texel and the next one carry water, by direction. It comes in streaks. */
  private readonly conductance: Float32Array[];
  private readonly grain: Float32Array;
  /** Cosine between gravity and the edge of the fabric grid that starts at a cell, along u and along v. */
  private readonly slopeU: Float32Array;
  private readonly slopeV: Float32Array;
  /** Share of the movement of one GPU update that one update here moves, along u and v. */
  private readonly wickU: number;
  private readonly wickV: number;
  private readonly creepU: number;
  private readonly creepV: number;
  private strip = 0;
  /** Of the row in hand. */
  private busy = false;

  constructor(private readonly maps: CpuMaps, grid: FabricGrid) {
    const { width, height, texels } = maps;
    this.conductance = [[4, 1, 11], [1, 2, 23], [2, 1, 37], [2, 1, 37]].map(([w, h, salt]) => {
      const out = new Float32Array(width * height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const streak = noise(x + 0.5, y + 0.5, w!, h!, width, height, salt!);
          const blotch = noise(x + 0.5, y + 0.5, 8, 4, width, height, 41);
          out[y * width + x] = Math.min(1, Math.max(0.03, 2.4 * streak * streak + 0.6 * blotch - 0.25));
        }
      }
      return out;
    });
    this.grain = Float32Array.from({ length: width * height }, (_, t) => lattice(t % width, (t / width) | 0, 53));
    const cells = maps.fabric.columns * maps.fabric.cellRows;
    this.slopeU = new Float32Array(cells);
    this.slopeV = new Float32Array(cells);
    // A texel here is several of the GPU's wide, and it is updated less often. A spreading of the same speed in the
    // world moves (GPU texel / texel)² times the interval of a share, and creeping (GPU texel / texel) times.
    const high = grid.closedV ? TIER_SPECS.high.tubeGrid : TIER_SPECS.high.sleeveGrid;
    const u = (grid.cells[0] * texels) / (high[0] * TIER_SPECS.high.texelsPerCell);
    const v = (grid.cells[1] * texels) / (high[1] * TIER_SPECS.high.texelsPerCell);
    this.wickU = Math.min(1, u * u * (STRIPS / 4));
    this.wickV = Math.min(1, v * v * (STRIPS / 4));
    this.creepU = Math.min(1, u * (STRIPS / 4));
    this.creepV = Math.min(1, v * (STRIPS / 4));
  }

  /** The turn of the next strip. `dt` is one tick. */
  tick(dt: number): void {
    const { maps } = this;
    const { height, wet } = maps;
    const from = Math.floor((this.strip * height) / STRIPS);
    const to = Math.floor(((this.strip + 1) * height) / STRIPS);
    this.strip = (this.strip + 1) % STRIPS;
    let any = false;
    for (let y = from - 1; y <= to && !any; y++) any = wet[(y + height) % height] === 1;
    if (!any) return;
    this.slopes(from, to);
    for (let y = from; y < to; y++) {
      const north = y + 1 < height ? y + 1 : maps.closedV ? 0 : -1;
      const own = wet[y] === 1;
      const above = north >= 0 && wet[north] === 1;
      if (!own && !above) continue;
      this.flow(y, north);
    }
    // After all the flows of the strip, so that what has just arrived dries with the rest.
    for (let y = from; y < to; y++) if (wet[y] === 1) this.dry(y, dt * STRIPS);
  }

  private flow(y: number, north: number): void {
    const { maps } = this;
    const { width, film, moisture, numbers } = maps;
    const net = numbers[NUMBERS.net] === 1;
    const directions = net ? 4 : 2;
    for (let x = 0; x < width; x++) {
      const a = y * width + x;
      for (let d = 0; d < directions; d++) {
        const row = STEP_Y[d] === 0 ? y : north;
        if (row < 0) continue;
        const b = row * width + ((x + STEP_X[d]! + width) % width);
        // Nothing moves between two that are neither wet enough to wick nor thick enough to creep.
        if (moisture[a * 2]! <= 0.3 && moisture[b * 2]! <= 0.3 && film[a * 4 + 3]! <= HOLDS && film[b * 4 + 3]! <= HOLDS) {
          continue;
        }
        this.flux(a, b, x, y, d, net);
        maps.wet[row] = 1;
        maps.changed[row] = ALL_MAPS;
      }
    }
  }

  /** What moves from texel `a` to texel `b`, which is one step of direction `d` further, in one update. */
  private flux(a: number, b: number, x: number, y: number, d: number, net: boolean): void {
    const { maps } = this;
    const { stain, film, moisture, numbers } = maps;
    const diagonal = d >= NORTH_EAST;
    // Water creeps from wet fibres into drier ones, as long as there is enough of it.
    const forward = moisture[a * 2]! >= moisture[b * 2]!;
    const wet = forward ? a : b;
    const dry = forward ? b : a;
    const drive = moisture[wet * 2]! - moisture[dry * 2]! - 0.05;
    const wicks = numbers[NUMBERS.wicks]!;
    if (drive > 0 && moisture[wet * 2]! > 0.3 && wicks > 0) {
      // Along the threads: around and along for a weave, diagonally for a net.
      const threads = net ? (diagonal ? 1 : 0.35) : 1;
      const share = d === EAST ? this.wickU : d === NORTH ? this.wickV : (this.wickU + this.wickV) / 2;
      const water = wicks * share * threads * this.conductance[d]![a]! * drive;
      // Pigment travels with the water, and stays behind where the water stops.
      const amount = stain[wet * 4 + 3]!;
      const pigment = Math.min(
        water * amount / Math.max(moisture[wet * 2]!, 0.05),
        Math.min(0.1 * amount, 0.1 * Math.max(1 - stain[dry * 4 + 3]!, 0)),
      );
      moisture[wet * 2] = moisture[wet * 2]! - water;
      moisture[dry * 2] = moisture[dry * 2]! + water;
      if (pigment > 0.001) move(stain, wet * 4, dry * 4, pigment / Math.max(amount, 1e-4));
    }
    // The film creeps downhill.
    if (diagonal) return;
    if (film[a * 4 + 3]! <= HOLDS && film[b * 4 + 3]! <= HOLDS) return;
    const down = this.slope(x, y, d);
    const source = down > 0 ? a : b;
    const thickness = film[source * 4 + 3]!;
    if (thickness <= HOLDS) return;
    const viscosity = numbers[NUMBERS.fluids + 8 * this.fluidOf(film, source * 4) + FLUID.viscosity]!;
    const moved = CREEP * (d === EAST ? this.creepU : this.creepV) * (1 - 0.85 * viscosity) * (thickness - HOLDS)
      * Math.abs(down);
    if (moved > 0.00002) move(film, source * 4, (source === a ? b : a) * 4, moved / thickness);
  }

  /** The slope from a texel to the next one, blended between the two nearest edges, so that a ridge drains neither. */
  private slope(x: number, y: number, d: number): number {
    const { texels, fabric } = this.maps;
    const { columns, cellRows, closedV } = fabric;
    const u = d === EAST ? (x + 1) / texels - 0.5 : (x + 0.5) / texels;
    const v = d === EAST ? (y + 0.5) / texels : (y + 1) / texels - 0.5;
    let i = Math.floor(u);
    let j = Math.floor(v);
    const t = d === EAST ? u - i : v - j;
    const row = (r: number) => (closedV ? (r + cellRows) % cellRows : Math.min(cellRows - 1, Math.max(0, r)));
    i = (i + columns) % columns;
    j = row(j);
    const values = d === EAST ? this.slopeU : this.slopeV;
    const first = values[j * columns + i]!;
    const second = values[d === EAST ? j * columns + ((i + 1) % columns) : row(j + 1) * columns + i]!;
    return first + (second - first) * t;
  }

  private slopes(from: number, to: number): void {
    const { maps } = this;
    const { fabric, texels, numbers } = maps;
    const { columns, cellRows, rows, closedV, position: p } = fabric;
    const gx = numbers[NUMBERS.gravity]!, gy = numbers[NUMBERS.gravity + 1]!, gz = numbers[NUMBERS.gravity + 2]!;
    const g = numbers[NUMBERS.gravity + 3]!;
    const cosine = (a: number, b: number): number => {
      const x = p[b]! - p[a]!, y = p[b + 1]! - p[a + 1]!, z = p[b + 2]! - p[a + 2]!;
      return ((x * gx + y * gy + z * gz) / Math.max(Math.sqrt(x * x + y * y + z * z), 1e-9)) * g;
    };
    for (let r = Math.floor(from / texels) - 1; r <= Math.floor(to / texels) + 1; r++) {
      if (!closedV && (r < 0 || r >= cellRows)) continue;
      const j = (r + cellRows) % cellRows;
      for (let i = 0; i < columns; i++) {
        const cell = j * columns + i;
        this.slopeU[cell] = cosine(cell * 4, (j * columns + ((i + 1) % columns)) * 4);
        this.slopeV[cell] = cosine(cell * 4, (((j + 1) % rows) * columns + i) * 4);
      }
    }
  }

  /** Soaking in and drying of one row. */
  private dry(y: number, dt: number): void {
    const { maps } = this;
    const { width, stain, film, moisture, numbers, ledger } = maps;
    const area = maps.texelArea;
    const absorbs = numbers[NUMBERS.absorbs]!;
    const poured = maps.poured;
    this.busy = false;
    for (let t = y * width, end = t + width; t < end; t++) {
      const i = t * 4;
      let thickness = film[i + 3]!;
      let water = moisture[t * 2]!;
      let gloss = Math.min(moisture[t * 2 + 1]!, 1);
      if (!(thickness > 0 || water > 0 || gloss > 0)) continue;
      // Water without pigment tells nothing about its fluid: the one being poured is the likeliest.
      let fluid = poured;
      if (thickness > 0) fluid = this.fluidOf(film, i);
      else if (stain[i + 3]! > 0.002) fluid = this.fluidOf(stain, i);
      const o = NUMBERS.fluids + 8 * fluid;
      if (thickness > 0 || water > 0) {
        const taken = Math.min(
          thickness, absorbs * dt * (0.4 + 1.2 * this.grain[t]!), Math.max(1 - water, 0) * FIBRE_FULL,
        );
        const drying = numbers[o + FLUID.drying]! * dt;
        const evaporated = Math.min(thickness - taken, (0.12 * thickness + 0.00003) * drying);
        const gone = taken + evaporated;
        if (gone > 0) {
          // What leaves the film leaves its pigment in the fibres, or on a surface that takes nothing.
          const strength = numbers[o + FLUID.strength]!;
          const due = (gone * strength) / STAIN_FULL;
          const amount = Math.min(due, Math.max(1 - stain[i + 3]!, 0));
          const per = amount / thickness;
          stain[i] = stain[i]! + film[i]! * per;
          stain[i + 1] = stain[i + 1]! + film[i + 1]! * per;
          stain[i + 2] = stain[i + 2]! + film[i + 2]! * per;
          stain[i + 3] = stain[i + 3]! + amount;
          ledger.saturated += (due - amount) * area;
          const stays = 1 - gone / thickness;
          for (let k = i; k < i + 4; k++) film[k] = film[k]! * stays;
          thickness -= gone;
          ledger.absorbed += taken * area;
          ledger.evaporated += evaporated * area;
        }
        water += taken / FIBRE_FULL;
        if (thickness < 0.0004) water -= (0.13 * water + 0.01) * drying;
        if (thickness < 0.00002) {
          ledger.evaporated += Math.max(thickness, 0) * area;
          film[i] = film[i + 1] = film[i + 2] = film[i + 3] = 0;
          thickness = 0;
        }
        water = water < 0.004 ? 0 : Math.min(water, 1);
      }
      if (thickness < 0.0004) gloss = Math.max(gloss - 0.6 * dt, 0);
      const full = stain[i + 3]!;
      if (full > 1) {
        ledger.saturated += (full - 1) * area;
        for (let k = i; k < i + 4; k++) stain[k] = stain[k]! / full;
      }
      moisture[t * 2] = water;
      moisture[t * 2 + 1] = gloss;
      this.busy = true;
    }
    if (this.busy) maps.changed[y] = ALL_MAPS;
    else maps.wet[y] = 0;
  }

  /** The fluid whose colour is nearest: the maps do not store the fluid. */
  private fluidOf(map: Float32Array, i: number): number {
    const { numbers } = this.maps;
    const per = 1 / Math.max(map[i + 3]!, 1e-9);
    const r = map[i]! * per, g = map[i + 1]! * per, b = map[i + 2]! * per;
    let best = 0;
    let nearest = Infinity;
    for (let f = 0; f < 4; f++) {
      const o = NUMBERS.fluids + 8 * f;
      const dr = numbers[o]! - r, dg = numbers[o + 1]! - g, db = numbers[o + 2]! - b;
      const off = dr * dr + dg * dg + db * db;
      if (off < nearest) {
        nearest = off;
        best = f;
      }
    }
    return best;
  }
}

/** A share of a premultiplied texel from one place of a map to another. */
function move(map: Float32Array, from: number, to: number, share: number): void {
  for (let k = 0; k < 4; k++) {
    const moved = map[from + k]! * share;
    map[from + k] = map[from + k]! - moved;
    map[to + k] = map[to + k]! + moved;
  }
}

/** Smooth noise with cells of w by h texels, which divide the size of the maps, so that it has no seam. */
function noise(x: number, y: number, w: number, h: number, width: number, height: number, salt: number): number {
  const qx = x / w, qy = y / h;
  const bx = Math.floor(qx), by = Math.floor(qy);
  let fx = qx - bx, fy = qy - by;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const nx = width / w, ny = height / h;
  const x0 = bx % nx, x1 = (bx + 1) % nx, y0 = by % ny, y1 = (by + 1) % ny;
  const low = lattice(x0, y0, salt) + (lattice(x1, y0, salt) - lattice(x0, y0, salt)) * fx;
  const high = lattice(x0, y1, salt) + (lattice(x1, y1, salt) - lattice(x0, y1, salt)) * fx;
  return low + (high - low) * fy;
}
