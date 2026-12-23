// Part S7c: the ripping rules of the GPU on the CPU fabric: the ladder of nylon, the cut that opens over time, and a rip
// that does not depend on the frame rate. S7f: a released rip leaves a hole that faces the camera, and a flung net keeps
// its ink.

import { describe, expect, it } from 'vitest';
import type { PointerSample, Vec3 } from '../../../src/contracts/simulation';
import type { FabricHit } from '../../../src/sim/fabric/picking';
import { DEAD, FREE, RUN, YOUNG } from '../../../src/simCpu/fabric/solver';
import { NEAR_FABRIC } from '../../../src/simCpu/fluid/particles';
import { Scene } from './scene';

const LONG = 120_000;
const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

function where(scene: Scene, fits: (word: number) => boolean): number[] {
  const { state } = scene.world.fabric;
  return [...state.keys()].filter((v) => fits(state[v]!));
}

/**
 * Pulls a vertex out at 45 degrees to its normal, seen from 45 degrees too: a rip only starts where the cloth faces the
 * camera. `ticksOf` are the ticks of each frame, over and over.
 */
function pullSeen(scene: Scene, nth: number, amount: number, ramp: number, end: number, ticksOf: readonly number[] = [2]) {
  const { vertex, normal, side } = scene.openVertex(nth);
  const start = scene.vertex(vertex);
  const way = add(add([0, 0, 0], side, Math.SQRT1_2), normal, Math.SQRT1_2);
  const forward = add(add([0, 0, 0], side, Math.SQRT1_2), normal, -Math.SQRT1_2);
  const frame = (ticks: number, sample: PointerSample) =>
    scene.run(1, [sample], { ticks, seconds: ticks / 120, cameraForward: forward });
  frame(2, scene.sample('grab', 'down', start, add([0, 0, 0], normal, -1)));
  let ticks = 0;
  for (let i = 0; ticks < end; i++) {
    const t = Math.min(ticksOf[i % ticksOf.length]!, end - ticks);
    ticks += t;
    frame(t, scene.sample('grab', 'move', add(start, way, amount * Math.min(1, ticks / ramp)), forward));
  }
  return Math.hypot(...add(scene.vertex(vertex), start, -1));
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
    pullSeen(scene, 11, 0.9, 60, 200);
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
    return { scene, moved: pullSeen(scene, 3, amount, ramp, end, ticksOf) };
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

// The camera that the stage starts with, on a canvas of 1280 by 720, and a pull on the front of the top strand of the
// knot, up and to the right.
const EYE: Vec3 = [0.7, 0.9, 2.9];
const unit = (a: Vec3): Vec3 => add([0, 0, 0], a, 1 / Math.hypot(...a));
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const FORWARD = unit(add([0, 0, 0], EYE, -1));
const RIGHT = unit(cross(FORWARD, [0, 1, 0]));
const UP = cross(RIGHT, FORWARD);

/** One pointer sample at a place on that canvas, then `frames` frames in all. */
function point(scene: Scene, tool: 'grab' | 'pour', phase: PointerSample['phase'], x: number, y: number, frames = 1): void {
  const half = Math.tan((20 * Math.PI) / 180);
  const direction = unit(add(add(FORWARD, RIGHT, (x / 640 - 1) * half * (16 / 9)), UP, (1 - y / 360) * half));
  scene.run(1, [{ pointerId: 1, tool, phase, pressure: 1, origin: EYE, direction }], { cameraForward: FORWARD });
  scene.run(frames - 1, [], { cameraForward: FORWARD });
}

function pullAway(scene: Scene, frames: number, after: () => void = () => {}): void {
  point(scene, 'grab', 'down', 690, 265, 5);
  for (let i = 1; i <= frames; i++) {
    point(scene, 'grab', 'move', 690 + (530 * i) / frames, 265 - (225 * i) / frames);
    after();
  }
}

describe.each(['fishnet', 'latex'] as const)('a released rip in %s', (type) => {
  it('leaves an open hole towards the camera, and the whole cloth goes home', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': type });
    pullAway(scene, 60);
    scene.run(30);
    point(scene, 'grab', 'up', 1220, 40, 180);
    const { columns, count, state } = scene.world.fabric;
    const torn = where(scene, (word) => (word & 63) !== 0);
    const facing = torn.filter((v) => dot(scene.world.fabric.homeNormal(v), EYE) > 0);
    expect(facing.length / torn.length).toBeGreaterThan(0.9);
    // The area of the gone cells as the camera sees it, from their diagonals.
    let open = 0;
    for (const v of where(scene, (word) => (word & DEAD) !== 0)) {
      const east = v % columns === columns - 1 ? v + 1 - columns : v + 1;
      const a = add(scene.vertex((east + columns) % count), scene.vertex(v), -1);
      const b = add(scene.vertex((v + columns) % count), scene.vertex(east), -1);
      open += Math.max(0, -dot(cross(a, b), FORWARD) / 2);
    }
    // About as large as on the WebGPU path: its net has 0.05 of gone cells after this pull, its latex 0.3.
    expect(open).toBeGreaterThan(0.05);
    expect(open).toBeLessThan(0.45);
    let away = 0;
    for (let v = 0; v < count; v++) if ((state[v]! & 63) === 0 && scene.world.fabric.fromHome(v) > 0.05) away++;
    expect(away / count).toBeLessThan(0.03);
  }, LONG);
});

describe('a flung net', () => {
  it('keeps its ink', async () => {
    const scene = await Scene.of('knot');
    point(scene, 'pour', 'down', 690, 215, 90);
    point(scene, 'pour', 'up', 690, 215, 45);
    pullAway(scene, 10);
    scene.run(24, [], { cameraForward: FORWARD });
    const { live, bits } = scene.world.fluid.particles;
    expect(live).toBeGreaterThan(150);
    // A flick tears nothing on the far side, where ink would drop through, and nearly all of it is still on the net.
    expect(scene.last.tornCells).toBe(0);
    let on = 0;
    for (let i = 0; i < live; i++) if ((bits[i]! & NEAR_FABRIC) !== 0) on++;
    expect(on / live).toBeGreaterThan(0.97);
  }, LONG);
});

describe('the hash of the tearing', () => {
  it('spreads over 0 to 1, as on the GPU', async () => {
    const { tearing } = (await Scene.of('knot')).world;
    const values = Array.from({ length: 10_000 }, (_, i) => tearing['hash'](i, i % 7));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    expect(values.reduce((sum, value) => sum + value, 0) / values.length).toBeCloseTo(0.5, 1);
  }, LONG);
});

describe('a pull in slow motion', () => {
  it('cuts no vertex free while no thread is broken', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'knit' });
    const { vertex, normal, side } = scene.openVertex();
    const at = scene.vertex(vertex);
    const run = (sample: PointerSample) => scene.run(1, [sample], { timeScale: 0.1, cameraForward: side });
    run(scene.sample('grab', 'down', at, add([0, 0, 0], normal, -1)));
    for (let i = 1; i <= 90; i++) {
      run(scene.sample('grab', 'move', add(at, normal, 0.9 * Math.min(1, i / 30)), side));
      // While no thread is broken, the two bits of the threads of every vertex are clear.
      if (where(scene, (word) => (word & 3) !== 0).length === 0) {
        expect(where(scene, (word) => (word & FREE) !== 0)).toHaveLength(0);
      }
    }
  }, LONG);
});

describe('an undo', () => {
  it('frees a piece that came apart as the undone step began', async () => {
    const scene = await Scene.of('knot');
    const { tearing, fabric } = scene.world;
    const { columns } = fabric;
    const cut = (stroke: number, column: number, row: number) =>
      tearing.cut(stroke, { grid: [column + 0.5, row + 0.5], position: [0, 0, 0] } as unknown as FabricHit);
    // Two cuts all round the tube.
    tearing.beginStroke();
    for (const [stroke, row] of [[1, 10], [2, 30]] as const) for (let i = 0; i <= columns; i++) cut(stroke, i, row);
    for (let frame = 0; frame < 300 && !tearing['freeing']; frame++) scene.run(1);
    expect(tearing['freeing']).not.toBeNull();
    // The next stroke begins before the piece is marked free, and breaks something elsewhere.
    tearing.beginStroke();
    cut(3, 0, 80);
    scene.run(2);
    scene.world.command({ type: 'undoTear' });
    scene.run(1);
    const inPiece = where(scene, (word) => (word & FREE) !== 0).map((v) => Math.floor(v / columns));
    expect(inPiece).toContain(20);
    expect(inPiece).not.toContain(80);
  }, LONG);
});
describe('the pass over the cells of torn fabric', () => {
  it('is skipped only when it would change nothing', async () => {
    const play = async (always: boolean) => {
      const scene = await Scene.of('knot', { 'fabric.type': 'nylon' });
      const { tearing, fabric } = scene.world;
      if (always) {
        const step = tearing.step.bind(tearing);
        tearing.step = (...args) => {
          tearing['stale'] = true;
          step(...args);
        };
      }
      pullSeen(scene, 11, 0.9, 60, 200);
      scene.release();
      cut(scene, 0.25);
      scene.run(150, [], { timeScale: 0.25 });
      scene.run(100);
      return { state: fabric.state.slice(), position: fabric.position.slice() };
    };
    const [skipping, always] = [await play(false), await play(true)];
    expect(skipping.state).toEqual(always.state);
    expect(skipping.position).toEqual(always.position);
  }, LONG);
});