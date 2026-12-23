// The s4 page, which drives and draws the real simulation, with measures of the stain, film and moisture maps.

import { TIER_SPECS } from '../../../src/contracts/quality';
import type { Vec3 } from '../../../src/contracts/simulation';
import '../s4/sim';
import { components, edgeWidths, seamSteps } from './measures';

const s = window.s4!;

async function maps() {
  const simulation = s.simulation();
  const { cells, closedV, uvWorldSize } = simulation.outputs.fabric;
  const [stain, film, moisture] = await Promise.all([
    simulation.readback('fabric.stainMap'), simulation.readback('fabric.filmMap'), simulation.readback('fabric.moistureMap'),
  ]);
  const perCell = TIER_SPECS.high.texelsPerCell;
  const [width, height] = [cells[0] * perCell, cells[1] * perCell];
  const area = (uvWorldSize[0] / width) * (uvWorldSize[1] / height);
  return { stain, film, moisture, width, height, area, closedV };
}

/** Every fourth number from `offset` on. */
function channel(map: Float32Array, stride: number, offset: number): Float32Array {
  const out = new Float32Array(map.length / stride);
  for (let i = 0; i < out.length; i++) out[i] = map[i * stride + offset]!;
  return out;
}

const sum = (values: Float32Array) => values.reduce((total, v) => total + v, 0);

/** Sums over the maps: film volume in world units, pigment in the fibres, and water. */
async function totals() {
  const m = await maps();
  return {
    film: sum(channel(m.film, 4, 3)) * m.area,
    pigment: sum(channel(m.stain, 4, 3)),
    colour: sum(channel(m.stain, 4, 2)),
    water: sum(channel(m.moisture, 2, 0)),
  };
}

/** Volume of the living particles, and of all that were poured. */
async function volumes() {
  const whole = TIER_SPECS.high.particleSpacing ** 3;
  const now = await s.living();
  let mass = 0;
  for (let i = 0; i < now.count; i++) mass += now.position[i * 4 + 3]!;
  return { particles: mass * whole, poured: s.count() * whole, live: now.count };
}

/** The amount of stain of each texel. */
async function amounts() {
  const m = await maps();
  return { values: channel(m.stain, 4, 3), width: m.width, height: m.height, closedV: m.closedV };
}

async function edges(level: number) {
  const a = await amounts();
  return edgeWidths(a.values, a.width, a.height, level);
}

async function islands(level: number) {
  const a = await amounts();
  return components(a.values, a.width, a.height, a.closedV, level);
}

/** The steps at the seams of the stain amount, and of the film thickness in units of 3 mm. */
async function seams() {
  const m = await maps();
  const film = channel(m.film, 4, 3).map((thickness) => thickness / 0.003);
  return {
    stain: seamSteps(channel(m.stain, 4, 3), m.width, m.height, m.closedV),
    film: seamSteps(film, m.width, m.height, m.closedV),
  };
}

let kept: Float32Array | undefined;
/** Keeps the stain map, or returns the largest difference of any number from the kept one. */
async function stainChange(): Promise<number> {
  const now = await s.simulation().readback('fabric.stainMap');
  const before = kept;
  kept = now;
  if (!before) return 0;
  let most = 0;
  for (let i = 0; i < now.length; i++) most = Math.max(most, Math.abs(now[i]! - before[i]!));
  return most;
}

/**
 * The highest point of the line where the fabric grid closes: around, the column u = 0, or along, the row v = 0. A pour
 * on it lies across that seam.
 */
async function topOfSeam(line: 'around' | 'along'): Promise<Vec3> {
  const position = await s.fabricPositions();
  const around = s.simulation().outputs.fabric.cells[0];
  const [step, end] = line === 'around' ? [around, position.length / 4] : [1, around];
  let best: Vec3 = [0, -9, 0];
  for (let v = 0; v < end; v += step) {
    if (position[v * 4 + 1]! > best[1]) best = [position[v * 4]!, position[v * 4 + 1]!, position[v * 4 + 2]!];
  }
  return best;
}
/** Voxels of the film on the object that show: the material starts at an amount of 0.1. */
async function traced(): Promise<number> {
  const film = await s.simulation().readback('objectFilm');
  return channel(film, 4, 3).reduce((count, a) => count + (a > 0.2 ? 1 : 0), 0);
}

const api = { ...s, traced, maps, totals, volumes, edges, islands, seams, stainChange, topOfSeam };
export type StainApi = typeof api;
declare global {
  interface Window {
    s5?: StainApi;
  }
}
window.s5 = api;
