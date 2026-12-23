// The stain, film and moisture maps of the fabric, as src/sim/coupling/maps has them on the GPU: textures over the grid
// of the fabric, here as floats. This file holds them, draws the deposits into them and wipes them; spread.ts lets them
// wick, creep and dry, and write.ts hands them to the main thread. The shader constants are ported by hand.

import type { TierSpec } from '../../../contracts/quality';
import type { Settings } from '../../../contracts/settings';
import type { Vec3 } from '../../../contracts/simulation';
import type { FabricGrid } from '../../../geometry/fabricGrid';
import { MAPS_BYTES, writeMaps } from '../../../sim/coupling/maps/params';
import type { Wipe } from '../../../sim/fluid/params';
import { DEAD, smoothstep, type FabricSolver } from '../../fabric/solver';
import { random } from '../../fluid/particles';

/** Film of this thickness, soaked in by a fluid of full stain strength, leaves a full stain. */
export const STAIN_FULL = 0.005;
/** Film of this thickness fills dry fibres with moisture. */
export const FIBRE_FULL = 0.0016;
/** Radius that the speck of a hit wets. */
const SPECK_RADIUS = 0.0065;
/** Widest disc in texels, on each side of its centre. */
const WIDEST = 16;

/** Which of the maps a row has changed in. */
export const STAIN = 1;
export const FILM = 2;
export const MOISTURE = 4;
export const ALL_MAPS = STAIN | FILM | MOISTURE;

// Where writeMaps puts its numbers, in floats.
export const NUMBERS = {
  texelU: 4, texelV: 5, volume: 6, radius: 7, soaks: 10, gravity: 12, contact: 11, poured: 19, absorbs: 20, wicks: 21, latex: 22,
  net: 23, fluids: 32,
} as const;
/** Of one fluid, from `fluids + 8 * index`: linear colour (0 to 2), then these. */
export const FLUID = { strength: 3, drying: 4, viscosity: 5, gloss: 6, splash: 7 } as const;

/**
 * Volume that went where. `received` is what the particles gave the maps; it is in the film, was `absorbed` into the
 * fibres (or left as a speck), `evaporated`, or was `removed` by the wipe or with a torn cell. Pigment that no fibre
 * had room for is `saturated`, as area of full stain.
 */
export interface Ledger {
  received: number;
  absorbed: number;
  evaporated: number;
  removed: number;
  saturated: number;
}

export class CpuMaps {
  readonly width: number;
  readonly height: number;
  /** Texels per cell on each axis. */
  readonly texels: number;
  readonly closedV: boolean;
  /** Premultiplied pigment in the fibres; premultiplied colour and thickness on top; water and gloss. */
  readonly stain: Float32Array;
  readonly film: Float32Array;
  readonly moisture: Float32Array;
  /** 1 for a row that may hold film, water or gloss: only those need a turn in spread.ts. */
  readonly wet: Uint8Array;
  /** By row: the maps that have changed there since they were last handed over. */
  readonly changed: Uint8Array;
  /** The uniform block of the GPU maps, filled by the same code. */
  readonly numbers = new Float32Array(MAPS_BYTES / 4);
  readonly ledger: Ledger = { received: 0, absorbed: 0, evaporated: 0, removed: 0, saturated: 0 };
  private readonly words = new Uint32Array(this.numbers.buffer);
  /** Whether anything has reached the maps since they were last cleared. */
  used = false;
  private readonly share = new Float64Array((2 * WIDEST + 2) ** 2);
  private readonly at = new Int32Array((2 * WIDEST + 2) ** 2);

  constructor(readonly fabric: FabricSolver, private readonly grid: FabricGrid, private readonly tier: TierSpec) {
    const [around, along] = grid.cells;
    this.texels = tier.texelsPerCell;
    this.width = around * this.texels;
    this.height = along * this.texels;
    this.closedV = grid.closedV;
    const size = this.width * this.height;
    this.stain = new Float32Array(size * 4);
    this.film = new Float32Array(size * 4);
    this.moisture = new Float32Array(size * 2);
    this.wet = new Uint8Array(this.height);
    this.changed = new Uint8Array(this.height);
  }

  /** Once per frame: the numbers of the fluids and the fabric, for ticks of `dt` seconds. */
  plan(settings: Readonly<Settings>, gravity: Vec3, dt: number): void {
    writeMaps(this.numbers.buffer, 0, this.grid, this.tier, settings, { dt, gravity, slots: 0, tick: 0, wipe: null });
  }

  clear(): void {
    this.stain.fill(0);
    this.film.fill(0);
    this.moisture.fill(0);
    this.wet.fill(0);
    this.changed.fill(ALL_MAPS);
    Object.assign(this.ledger, { received: 0, absorbed: 0, evaporated: 0, removed: 0, saturated: 0 });
    this.used = false;
  }

  /**
   * A soft disc of `volume` of a fluid around the place (u, v) of a cell (maps/deposit.wgsl). A speck is small, and
   * its mass is stain at once. Dead cells take nothing; the rest of the disc takes their share.
   */
  deposit(cell: number, u: number, v: number, volume: number, fluid: number, speck: boolean): void {
    const { width, height, texels, numbers, share, at } = this;
    const columns = this.fabric.columns;
    const state = this.fabric.state;
    const du = numbers[NUMBERS.texelU]!, dv = numbers[NUMBERS.texelV]!;
    const radius = speck ? SPECK_RADIUS : numbers[NUMBERS.radius]!;
    // At least two texels, so that no disc is a square.
    const rx = Math.min(WIDEST, Math.max(radius / du, 2));
    const ry = Math.min(WIDEST, Math.max(radius / dv, 2));
    const cx = (cell % columns + u) * texels;
    const cy = (Math.floor(cell / columns) + v) * texels;
    let count = 0;
    let sum = 0;
    for (let y = Math.ceil(cy - ry - 0.5), lastY = Math.floor(cy + ry - 0.5); y <= lastY; y++) {
      if (!this.closedV && (y < 0 || y >= height)) continue;
      const row = (y + height) % height;
      const cells = ((row / texels) | 0) * columns;
      const b = (y + 0.5 - cy) / ry;
      for (let x = Math.ceil(cx - rx - 0.5), lastX = Math.floor(cx + rx - 0.5); x <= lastX; x++) {
        const a = (x + 0.5 - cx) / rx;
        const d = a * a + b * b;
        if (d >= 1) continue;
        const column = (x + width) % width;
        if ((state[cells + ((column / texels) | 0)]! & DEAD) !== 0) continue;
        const w = (1 - d) * (1 - d);
        share[count] = w;
        at[count++] = row * width + column;
        sum += w;
      }
    }
    this.ledger.received += volume;
    // Every cell under the disc is torn: it goes with them.
    if (sum <= 0) {
      this.ledger.removed += volume;
      return;
    }
    this.used = true;
    const o = NUMBERS.fluids + 8 * fluid;
    const r = numbers[o]!, g = numbers[o + 1]!, blue = numbers[o + 2]!;
    const strength = numbers[o + FLUID.strength]!;
    const gloss = numbers[o + FLUID.gloss]!;
    const latex = numbers[NUMBERS.latex] === 1;
    const { stain, film, moisture } = this;
    const perTexel = volume / (sum * du * dv);
    let kinds = 0;
    for (let k = 0; k < count; k++) {
      const t = at[k]!;
      const thickness = share[k]! * perTexel;
      const i = t * 4;
      if (speck && !latex) {
        const amount = Math.min(thickness * strength / STAIN_FULL, 1);
        stain[i] = stain[i]! + r * amount;
        stain[i + 1] = stain[i + 1]! + g * amount;
        stain[i + 2] = stain[i + 2]! + blue * amount;
        stain[i + 3] = stain[i + 3]! + amount;
        this.ledger.absorbed += thickness * du * dv;
        this.ledger.saturated += (thickness * strength / STAIN_FULL - amount) * du * dv;
        kinds |= STAIN;
      } else {
        film[i] = film[i]! + r * thickness;
        film[i + 1] = film[i + 1]! + g * thickness;
        film[i + 2] = film[i + 2]! + blue * thickness;
        film[i + 3] = film[i + 3]! + thickness;
        kinds |= FILM;
      }
      if (!latex) {
        moisture[t * 2] = moisture[t * 2]! + 0.3 * thickness / FIBRE_FULL;
        moisture[t * 2 + 1] = moisture[t * 2 + 1]! + gloss * thickness / 0.0004;
        kinds |= MOISTURE;
      }
      const row = (t / width) | 0;
      this.wet[row] = 1;
      this.changed[row] = this.changed[row]! | kinds;
    }
  }

  /** What is wet drops out of torn cells, and their fibres are gone. */
  dropTorn(): void {
    const { columns, cellRows, state } = this.fabric;
    for (let cell = 0; cell < columns * cellRows; cell++) {
      if ((state[cell]! & DEAD) === 0) continue;
      const x = (cell % columns) * this.texels;
      const y = Math.floor(cell / columns) * this.texels;
      for (let j = y; j < y + this.texels; j++) {
        for (let t = j * this.width + x, end = t + this.texels; t < end; t++) {
          const i = t * 4;
          if (!(this.stain[i + 3]! > 0 || this.film[i + 3]! > 0 || this.moisture[t * 2]! > 0)) continue;
          this.ledger.removed += this.film[i + 3]! * this.texelArea;
          this.stain.fill(0, i, i + 4);
          this.film.fill(0, i, i + 4);
          this.moisture.fill(0, t * 2, t * 2 + 2);
          this.changed[j] = ALL_MAPS;
        }
      }
    }
  }

  /** One tick under the brush: film and water go, the stain fades (the erase pass of maps/spread.wgsl). */
  wipe({ origin, direction, radius, reach }: Wipe): void {
    if (!this.used) return;
    const { texels, width } = this;
    const { columns, cellRows, rows, position: p } = this.fabric;
    const [ox, oy, oz] = origin;
    const [dx, dy, dz] = direction;
    const away = (x: number, y: number, z: number): number => {
      const ax = x - ox, ay = y - oy, az = z - oz;
      const along = Math.min(reach, Math.max(0, ax * dx + ay * dy + az * dz));
      const bx = ax - dx * along, by = ay - dy * along, bz = az - dz * along;
      return Math.sqrt(bx * bx + by * by + bz * bz);
    };
    for (let cell = 0; cell < columns * cellRows; cell++) {
      const i = cell % columns;
      const j = (cell - i) / columns;
      const next = (i + 1) % columns;
      const a = cell * 4, b = (j * columns + next) * 4;
      const c = (((j + 1) % rows) * columns + i) * 4, d = (((j + 1) % rows) * columns + next) * 4;
      const mx = (p[a]! + p[b]! + p[c]! + p[d]!) / 4;
      const my = (p[a + 1]! + p[b + 1]! + p[c + 1]! + p[d + 1]!) / 4;
      const mz = (p[a + 2]! + p[b + 2]! + p[c + 2]! + p[d + 2]!) / 4;
      const half = Math.max(
        Math.hypot(p[a]! - mx, p[a + 1]! - my, p[a + 2]! - mz), Math.hypot(p[b]! - mx, p[b + 1]! - my, p[b + 2]! - mz),
        Math.hypot(p[c]! - mx, p[c + 1]! - my, p[c + 2]! - mz), Math.hypot(p[d]! - mx, p[d + 1]! - my, p[d + 2]! - mz),
      );
      if (away(mx, my, mz) > radius + half) continue;
      for (let y = 0; y < texels; y++) {
        const fy = (y + 0.5) / texels;
        const row = j * texels + y;
        for (let x = 0; x < texels; x++) {
          const fx = (x + 0.5) / texels;
          const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
          const under = 1 - smoothstep(0.6, 1, away(
            p[a]! * wa + p[b]! * wb + p[c]! * wc + p[d]! * wd,
            p[a + 1]! * wa + p[b + 1]! * wb + p[c + 1]! * wc + p[d + 1]! * wd,
            p[a + 2]! * wa + p[b + 2]! * wb + p[c + 2]! * wc + p[d + 2]! * wd,
          ) / Math.max(radius, 1e-6));
          if (under <= 0) continue;
          const t = row * width + i * texels + x;
          const stays = 1 - 0.25 * under;
          this.ledger.removed += this.film[t * 4 + 3]! * (1 - stays) * this.texelArea;
          for (let k = t * 4; k < t * 4 + 4; k++) {
            this.stain[k] = this.stain[k]! * (1 - 0.05 * under);
            this.film[k] = this.film[k]! * stays;
          }
          this.moisture[t * 2] = this.moisture[t * 2]! * stays;
          this.moisture[t * 2 + 1] = this.moisture[t * 2 + 1]! * stays;
          this.changed[row] = ALL_MAPS;
        }
      }
    }
  }

  /** The fluid that is being poured, as an index into FLUID_IDS. */
  get poured(): number {
    return this.words[NUMBERS.poured]!;
  }

  get texelArea(): number {
    return this.numbers[NUMBERS.texelU]! * this.numbers[NUMBERS.texelV]!;
  }
}

/** A number from 0 to 1 that is fixed for a place of the grid. */
export function lattice(x: number, y: number, salt: number): number {
  return random((Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ salt) >>> 0);
}
