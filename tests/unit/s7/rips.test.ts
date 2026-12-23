// Part S7c: the ripping rules of the GPU on the CPU fabric: the ladder of nylon, the cut that opens over time, and a rip
// that does not depend on the frame rate.

import { describe, expect, it } from 'vitest';
import type { PointerSample, Vec3 } from '../../../src/contracts/simulation';
import { DEAD, FREE, RUN, YOUNG } from '../../../src/simCpu/fabric/solver';
import { Scene } from './scene';

const LONG = 120_000;
const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

function where(scene: Scene, fits: (word: number) => boolean): number[] {
  const { state } = scene.world.fabric;
  return [...state.keys()].filter((v) => fits(state[v]!));
}

/** One cut stroke of 13 places along the cloth. */
function cut(scene: Scene, timeScale = 1): void {
  const { vertex, normal, side } = scene.openVertex();
  const at = scene.vertex(vertex);
  const inward = add([0, 0, 0], normal, -1);
  for (let i = -6; i <= 6; i++) {
    const phase = i === -6 ? 'down' : i === 6 ? 'up' : 'move';
    scene.run(1, [scene.sample('cut', phase, add(at, side, i * 0.018), inward)], { timeScale });
  }
}

/** Mean area of the dead cells, from their diagonals. */
function openArea(scene: Scene): number {
  const { columns, count } = scene.world.fabric;
  const dead = where(scene, (word) => (word & DEAD) !== 0);
  let area = 0;
  for (const v of dead) {
    const east = v % columns === columns - 1 ? v + 1 - columns : v + 1;
    const a = add(scene.vertex((east + columns) % count), scene.vertex(v), -1);
    const b = add(scene.vertex((v + columns) % count), scene.vertex(east), -1);
    area += Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]) / 2;
  }
  return area / dead.length;
}

/** The red of the cell map at the cell of a vertex. */
function drawn(scene: Scene, vertices: readonly number[]): number[] {
  const { columns, cellRows, count } = scene.world.fabric;
  const vectors = () => new Float32Array((columns + 1) * (cellRows + 1) * 4);
  const out = {
    ...scene.world.fluid.output.arrays,
    position: vectors(), normal: vectors(), tangent: vectors(), strain: vectors(), cellMap: new Uint8Array(columns * cellRows * 4),
    // Nothing is poured, so no map is written.
    stainMap: new Uint16Array(), filmMap: new Uint16Array(), moistureMap: new Uint16Array(),
    objectFilm: new Uint8Array(),
  };
  scene.world.write(out);
  return vertices.filter((v) => v < count).map((v) => out.cellMap[v * 4]!);
}

describe('nylon', () => {
  it('runs a narrow ladder with rungs along the object, and undo takes it back', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'nylon' });
    scene.grab(scene.openVertex(11), 0.9, 100);
    const { columns } = scene.world.fabric;
    const run = where(scene, (word) => (word & RUN) !== 0);
    expect(new Set(run.map((v) => v % columns)).size).toBeLessThanOrEqual(5);
    expect(new Set(run.map((v) => Math.floor(v / columns))).size).toBeGreaterThanOrEqual(6);
    // Rungs are the cells of the run that are not gone.
    expect(where(scene, (word) => (word & (RUN | DEAD)) === RUN).length).toBeGreaterThan(0);
    expect(scene.last.tornCells).toBeGreaterThanOrEqual(6);
    expect(where(scene, (word) => (word & FREE) !== 0)).toHaveLength(0);
    expect(scene.finite()).toBe(true);
    scene.release();
    scene.world.command({ type: 'undoTear' });
    expect(where(scene, (word) => word !== 0)).toHaveLength(0);
  }, LONG);
});

describe('a cut', () => {
  it('shows as a hairline and opens over about half a second', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'latex' });
    cut(scene);
    const dead = where(scene, (word) => (word & DEAD) !== 0);
    expect(dead.length).toBeGreaterThanOrEqual(3);
    expect(where(scene, (word) => (word & (DEAD | YOUNG)) === (DEAD | YOUNG)).length).toBeGreaterThan(0);
    expect(Math.max(...drawn(scene, dead))).toBeGreaterThan(0);
    const narrow = openArea(scene);
    scene.run(45);
    expect(where(scene, (word) => (word & YOUNG) !== 0)).toHaveLength(0);
    expect(Math.max(...drawn(scene, dead))).toBe(0);
    expect(openArea(scene)).toBeGreaterThan(2 * narrow);
    expect(scene.finite()).toBe(true);
  }, LONG);

  it('opens later in slow motion', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'latex' });
    cut(scene, 0.25);
    scene.run(45, [], { timeScale: 0.25 });
    expect(where(scene, (word) => (word & YOUNG) !== 0).length).toBeGreaterThan(0);
  }, LONG);
});

describe('a pull at another frame rate', () => {
  /** Ticks of each frame, over and over. */
  const RATES = [[1], [3], [3, 1, 2]];

  /** A pull to `amount` over `ramp` ticks, held until `end`. */
  async function pull(type: 'latex' | 'nylon', ticksOf: readonly number[], amount: number, ramp: number, end: number) {
    const scene = await Scene.of('knot', { 'fabric.type': type });
    const target = scene.openVertex(3);
    const start = scene.vertex(target.vertex);
    const inward = add([0, 0, 0], target.normal, -1);
    const frame = (ticks: number, sample: PointerSample) =>
      scene.run(1, [sample], { ticks, seconds: ticks / 120, cameraForward: target.side });
    frame(2, scene.sample('grab', 'down', start, inward));
    let ticks = 0;
    for (let i = 0; ticks < end; i++) {
      const t = Math.min(ticksOf[i % ticksOf.length]!, end - ticks);
      ticks += t;
      frame(t, scene.sample('grab', 'move', add(start, target.normal, amount * Math.min(1, ticks / ramp)), target.side));
    }
    return { scene, moved: Math.hypot(...add(scene.vertex(target.vertex), start, -1)) };
  }

  it('moves the pinched vertex at the same speed, never faster than 3 per second', async () => {
    // Asked for at once: only the speed limit holds it back.
    const moved: number[] = [];
    for (const rate of RATES) moved.push((await pull('latex', rate, 1, 1, 30)).moved);
    expect(Math.max(...moved) - Math.min(...moved)).toBeLessThan(0.03);
    expect(Math.max(...moved)).toBeLessThanOrEqual((3 * 30) / 120 + 0.02);
  }, LONG);

  it.each(['latex', 'nylon'] as const)('rips %s about the same', async (type) => {
    const torn: number[] = [];
    for (const rate of RATES) torn.push((await pull(type, rate, 1.2, 90, 150)).scene.last.tornCells);
    expect(Math.min(...torn)).toBeGreaterThan(0);
    expect(Math.max(...torn)).toBeLessThanOrEqual(1.6 * Math.min(...torn));
  }, LONG);
});
