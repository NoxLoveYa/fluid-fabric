import { beforeAll, describe, expect, it } from 'vitest';
import type { ObjectMeshData } from '../../../src/contracts/geometry';
import { TIER_SPECS } from '../../../src/contracts/quality';
import { defaultSettings, type SettingsPatch } from '../../../src/contracts/settings';
import type { GpuContext, PointerSample, ReadbackSource, SimTool, Simulation, Vec3 } from '../../../src/contracts/simulation';
import { buildObject } from '../../../src/geometry';
import { createStubSimulation } from '../../../src/stub';

const ORIGIN: Vec3 = [0, 0, 3];
const SOURCES: readonly ReadbackSource[] = [
  'fabric.position', 'fabric.normal', 'fabric.strain', 'fabric.cellMap', 'fabric.stainMap', 'fabric.filmMap',
  'fabric.moistureMap', 'fluid.position', 'fluid.axis', 'fluid.velocity', 'fluid.contact', 'objectFilm',
];

let knot: ObjectMeshData;
beforeAll(async () => {
  knot = await buildObject({ kind: 'knot' });
});

// The stub never touches the renderer.
const create = (object = knot, patch: SettingsPatch = {}, seed = 1): Promise<Simulation> => createStubSimulation({
  context: {} as GpuContext, object, settings: { ...defaultSettings(), ...patch }, tier: 'high', seed,
});

/** A pointer on the ray from ORIGIN through a point on the plane z = 0. */
function pointer(tool: SimTool, phase: PointerSample['phase'], x: number, y: number): PointerSample {
  const length = Math.hypot(x, y, 3);
  return { pointerId: 1, tool, phase, origin: ORIGIN, direction: [x / length, y / length, -3 / length], pressure: 1 };
}

const frame = (simulation: Simulation, pointers: PointerSample[] = [], timeScale = 1) => simulation.step({
  deltaSeconds: 1 / 60, timeScale, gravity: [0, -9.8, 0], cameraForward: [0, 0, -1], pointers,
});

function hold(simulation: Simulation, tool: SimTool, frames: number, path: (share: number) => [number, number]): void {
  frame(simulation, [pointer(tool, 'down', ...path(0))]);
  for (let i = 1; i <= frames; i++) frame(simulation, [pointer(tool, 'move', ...path(i / frames))]);
}

const release = (simulation: Simulation, tool: SimTool) => frame(simulation, [pointer(tool, 'up', 0, 0)]);

/** Largest z of the fabric, which is on the side of the pointer. */
async function nearestZ(simulation: Simulation): Promise<number> {
  const position = await simulation.readback('fabric.position');
  return position.reduce((most, value, i) => (i % 4 === 2 ? Math.max(most, value) : most), -Infinity);
}

const largest = async (simulation: Simulation, source: ReadbackSource) =>
  (await simulation.readback(source)).reduce((most, value) => Math.max(most, value), -Infinity);

/** The knot reaches this point of the plane z = 0 at its right side. */
const ON_KNOT: [number, number] = [0.85, 0];
/** Beside the fabric, with the top of the knot below. */
const ABOVE_KNOT: [number, number] = [0, 0.9];

describe('stub simulation', () => {
  it('gives the same arrays, bit for bit, for the same seed and steps', { timeout: 20_000 }, async () => {
    const run = async (seed: number) => {
      const simulation = await create(knot, { 'fluid.ink.stringiness': 0.9 }, seed);
      hold(simulation, 'pour', 60, (t) => [0.1 * t, 0.9]);
      release(simulation, 'pour');
      hold(simulation, 'cut', 10, (t) => [0.75 + 0.2 * t, 0]);
      release(simulation, 'cut');
      hold(simulation, 'grab', 20, (t) => [ON_KNOT[0] + 0.9 * t, 0]);
      return Promise.all(SOURCES.map((source) => simulation.readback(source)));
    };
    const [first, second, other] = await Promise.all([run(1), run(1), run(2)]);
    SOURCES.forEach((source, i) => {
      expect(first[i]!.length, source).toBeGreaterThan(0);
      expect(Buffer.from(first[i]!.buffer).equals(Buffer.from(second[i]!.buffer)), source).toBe(true);
    });
    const position = SOURCES.indexOf('fluid.position');
    expect(Buffer.from(first[position]!.buffer).equals(Buffer.from(other[position]!.buffer))).toBe(false);
  });

  it('starts relaxed, 0.012 above the tube, and closes at the seams', async () => {
    const simulation = await create();
    const { fabric, tier } = simulation.outputs;
    expect(tier).toBe('lite');
    expect(fabric.cells).toEqual(TIER_SPECS.lite.tubeGrid);
    expect(fabric.vertexCount).toBe(33 * 129);
    expect(fabric.uvWorldSize[0]).toBeCloseTo(2 * Math.PI * 0.15, 1);
    expect(fabric.uvWorldSize[1]).toBeCloseTo(9.2, 0);
    for (let i = 0; i < fabric.vertexCount; i++) {
      expect(fabric.strain.getX(i)).toBeCloseTo(1, 5);
      expect(fabric.strain.getY(i)).toBeCloseTo(1, 5);
      expect(fabric.position.getW(i)).toBeCloseTo(1, 5);
    }
    const vertex = (i: number, j: number) => [0, 1, 2].map((k) => fabric.position.getComponent(j * 33 + i, k));
    expect(vertex(32, 7)).toEqual(vertex(0, 7));
    expect(vertex(7, 128)).toEqual(vertex(7, 0));
  });

  it.each(['tube', 'sleeve'] as const)('has front faces and normals that point away from the object: %s', async (kind) => {
    const simulation = await create(kind === 'tube' ? knot : ellipsoid());
    const { fabric } = simulation.outputs;
    const centre = kind === 'sleeve' ? () => [0, 0, 0] : nearestOnLine(knot);
    const p = (i: number) => [fabric.position.getX(i), fabric.position.getY(i), fabric.position.getZ(i)] as const;
    let wrong = 0;
    for (let t = 0; t < fabric.index.count; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => p(fabric.index.getX(t + k))) as [Point, Point, Point];
      const face = cross(sub(b, a), sub(c, a));
      const out = sub(a, centre(a) as unknown as Point);
      const i = fabric.index.getX(t);
      if (dot(face, out) <= 0) wrong++;
      if (dot([fabric.normal.getX(i), fabric.normal.getY(i), fabric.normal.getZ(i)], out) <= 0) wrong++;
    }
    expect(wrong).toBe(0);
  });

  it('pulls a sharp peak toward the pointer, stretches it, and springs back', async () => {
    const simulation = await create();
    const before = await simulation.readback('fabric.position');
    hold(simulation, 'grab', 30, (t) => [ON_KNOT[0] + 0.4 * t, 0]);
    const pulled = await simulation.readback('fabric.position');
    let most = 0;
    for (let i = 0; i < pulled.length; i += 4) most = Math.max(most, Math.hypot(pulled[i]! - before[i]!, pulled[i + 1]! - before[i + 1]!, pulled[i + 2]! - before[i + 2]!));
    expect(most).toBeGreaterThan(0.25);
    expect(most).toBeLessThan(0.45);
    expect(await largest(simulation, 'fabric.strain')).toBeGreaterThan(1.5);
    expect(simulation.stats.tornCells).toBe(0);
    release(simulation, 'grab');
    for (let i = 0; i < 90; i++) frame(simulation);
    expect(await simulation.readback('fabric.position')).toEqual(before);
  });

  it('keeps pulled fabric outside the object, the middle of every triangle too', { timeout: 20_000 }, async () => {
    const simulation = await create();
    // The camera and the drag of the end-to-end check, which leads across the strand.
    const eye: Point = [0.7, 0.9, 2.9];
    const toward = (point: Point): Vec3 => {
      const [x, y, z] = sub(point, eye);
      const length = Math.hypot(x, y, z);
      return [x / length, y / length, z / length];
    };
    for (let i = 0; i <= 40; i++) {
      const t = Math.min(1, i / 30);
      simulation.step({
        deltaSeconds: 1 / 60, timeScale: 1, gravity: [0, -9.8, 0], cameraForward: toward([0, 0, 0]),
        pointers: [{
          pointerId: 1, tool: 'grab', phase: i === 0 ? 'down' : 'move', origin: eye, pressure: 1,
          direction: toward([0.75 + 0.45 * t, 0.1 + 0.15 * t, 0.2]),
        }],
      });
    }
    const { position, index } = simulation.outputs.fabric;
    const nearest = nearestOnLine(knot);
    let deepest = Infinity;
    for (let t = 0; t < index.count; t += 3) {
      const middle = [0, 1, 2].map((k) => (position.getComponent(index.getX(t), k)
        + position.getComponent(index.getX(t + 1), k) + position.getComponent(index.getX(t + 2), k)) / 3) as unknown as Point;
      deepest = Math.min(deepest, Math.hypot(...sub(middle, nearest(middle))));
    }
    expect(await largest(simulation, 'fabric.strain')).toBeGreaterThan(2);
    expect(simulation.stats.tornCells).toBe(0);
    expect(deepest).toBeGreaterThan(0.138);
  });

  it('tears beyond a pull of 0.6 and on a cut, and undoes one stroke at a time', async () => {
    const simulation = await create();
    const depths: number[] = [];
    let torn = 0;
    simulation.on('undoDepth', (depth) => depths.push(depth));
    simulation.on('tear', ({ cells }) => (torn += cells));
    hold(simulation, 'cut', 10, (t) => [0.75 + 0.2 * t, 0]);
    release(simulation, 'cut');
    const afterCut = await simulation.readback('fabric.cellMap');
    expect(torn).toBe(simulation.stats.tornCells);
    expect(torn).toBeGreaterThan(3);
    expect(simulation.outputs.threads.count).toBeGreaterThan(0);

    hold(simulation, 'grab', 30, (t) => [ON_KNOT[0], 0.35 - 0.95 * t]);
    release(simulation, 'grab');
    expect(simulation.stats.tornCells).toBeGreaterThan(afterCut.filter((alive, i) => i % 4 === 0 && alive === 0).length);
    // A stroke in empty space tears nothing and adds no step.
    hold(simulation, 'cut', 3, () => [0, 1.5]);
    release(simulation, 'cut');
    expect(depths).toEqual([1, 2]);

    simulation.dispatch({ type: 'undoTear' });
    expect(await simulation.readback('fabric.cellMap')).toEqual(afterCut);
    simulation.dispatch({ type: 'undoTear' });
    simulation.dispatch({ type: 'undoTear' });
    frame(simulation);
    expect(simulation.stats.tornCells).toBe(0);
    expect(simulation.outputs.threads.count).toBe(0);
    expect(depths).toEqual([1, 2, 1, 0]);
  });

  it('pours particles that stain the fabric, and through openings wet the object', async () => {
    const simulation = await create(knot, { 'fluid.ink.stringiness': 0.9 });
    hold(simulation, 'pour', 90, () => ABOVE_KNOT);
    expect(simulation.nozzle?.fluid).toBe('ink');
    expect(simulation.outputs.strings.count).toBeGreaterThan(0);
    const contact = await simulation.readback('fluid.contact');
    expect(contact).toHaveLength(simulation.stats.liveParticles * 4);
    expect(contact.some((value, i) => i % 4 === 1 && value === 1)).toBe(true);
    expect(contact.some((value, i) => i % 4 === 2 && value === 1)).toBe(true);
    expect(await largest(simulation, 'fabric.stainMap')).toBeGreaterThan(0.3);
    expect((await simulation.readback('objectFilm')).some((value) => value > 0.2)).toBe(true);
    release(simulation, 'pour');
    expect(simulation.nozzle).toBeNull();
  });

  it('keeps fluid off the object under latex, dries the film and keeps the stain', async () => {
    const simulation = await create(knot, { 'fabric.type': 'latex', 'fluid.ink.dryingSpeed': 1 });
    hold(simulation, 'pour', 60, () => ABOVE_KNOT);
    release(simulation, 'pour');
    expect((await simulation.readback('objectFilm')).every((value) => value === 0)).toBe(true);
    const sum = async (source: ReadbackSource) => (await simulation.readback(source)).reduce((total, value) => total + value, 0);
    simulation.dispatch({ type: 'reset', scope: 'fluid' });
    const [stain, film] = [await sum('fabric.stainMap'), await sum('fabric.filmMap')];
    for (let i = 0; i < 480; i++) frame(simulation);
    expect(await sum('fabric.stainMap')).toBe(stain);
    expect(await sum('fabric.filmMap')).toBeLessThan(film * 0.3);
  });

  it('stops at the budget and at a pause', async () => {
    const simulation = await create();
    simulation.setBudget({ maxLiveParticles: 50, fabricIterations: 1 });
    hold(simulation, 'pour', 60, () => ABOVE_KNOT);
    expect(simulation.stats.liveParticles).toBeLessThanOrEqual(50);
    const before = await simulation.readback('fluid.position');
    frame(simulation, [], 0);
    expect(simulation.stats.ticksLastFrame).toBe(0);
    expect(await simulation.readback('fluid.position')).toEqual(before);
  });

  it('dents under poke, pushes with blow and clears with wipe', async () => {
    const poked = await create();
    // Right on the top of a strand that faces the pointer.
    const top = await highestTowardPointer(poked);
    hold(poked, 'poke', 20, () => top);
    expect(await nearestZ(poked)).toBeLessThan(await nearestZ(await create()) + 1e-6);
    expect(await largest(poked, 'fabric.strain')).toBeGreaterThan(1.02);

    const blown = await create();
    const calm = await create();
    for (const simulation of [blown, calm]) hold(simulation, 'pour', 10, () => ABOVE_KNOT);
    for (const simulation of [blown, calm]) release(simulation, 'pour');
    hold(blown, 'blow', 5, () => ABOVE_KNOT);
    for (let i = 0; i < 6; i++) frame(calm);
    const z = (values: Float32Array) => values.filter((_, i) => i % 4 === 2).reduce((sum, value) => sum + value, 0) / (values.length / 4);
    expect(z(await blown.readback('fluid.velocity'))).toBeLessThan(z(await calm.readback('fluid.velocity')) - 0.1);

    const wiped = await create();
    hold(wiped, 'pour', 60, () => [0.5, 0.7]);
    release(wiped, 'pour');
    const stain = async () => (await wiped.readback('fabric.stainMap')).reduce((sum, value) => sum + value, 0);
    const before = await stain();
    hold(wiped, 'wipe', 30, (t) => [0.45 + 0.1 * t, 0.7]);
    expect(await stain()).toBeLessThan(before * 0.9);
  });

  it('replaces every output when it loads an object, and says so', async () => {
    const simulation = await create();
    hold(simulation, 'pour', 30, () => ABOVE_KNOT);
    const old = simulation.outputs;
    let announced = 0;
    simulation.on('outputsChanged', (outputs) => (announced = outputs.generation));
    await simulation.loadObject(ellipsoid());
    expect(announced).toBe(old.generation + 1);
    expect(simulation.outputs.fabric.cells).toEqual(TIER_SPECS.lite.sleeveGrid);
    expect(simulation.outputs.fabric.closedV).toBe(false);
    expect(simulation.outputs.fabric.position).not.toBe(old.fabric.position);
    frame(simulation);
    expect(simulation.stats.liveParticles).toBe(0);
  });
});

type Point = readonly [number, number, number];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function nearestOnLine(object: ObjectMeshData): (point: Point) => Point {
  if (object.topology.kind !== 'tube') throw new Error('no tube');
  const line = object.topology.centreLine;
  return (point) => {
    let nearest = 0;
    let least = Infinity;
    for (let i = 0; i < line.length; i += 3) {
      const d = Math.hypot(line[i]! - point[0], line[i + 1]! - point[1], line[i + 2]! - point[2]);
      if (d < least) [least, nearest] = [d, i];
    }
    return [line[nearest]!, line[nearest + 1]!, line[nearest + 2]!];
  };
}

async function highestTowardPointer(simulation: Simulation): Promise<[number, number]> {
  const position = await simulation.readback('fabric.position');
  let best = 0;
  for (let i = 0; i < position.length; i += 4) if (position[i + 2]! > position[best + 2]!) best = i;
  // Perspective from ORIGIN onto the plane z = 0.
  const share = 3 / (3 - position[best + 2]!);
  return [position[best]! * share, position[best + 1]! * share];
}

/** Six corners are enough for an object with a sleeve around y. */
function ellipsoid(): ObjectMeshData {
  const positions = new Float32Array([0.5, 0, 0, -0.5, 0, 0, 0, 0.9, 0, 0, -0.9, 0, 0, 0, 0.6, 0, 0, -0.6]);
  const indices = new Uint32Array([0, 2, 4, 4, 2, 1, 1, 2, 5, 5, 2, 0, 4, 3, 0, 1, 3, 4, 5, 3, 1, 0, 3, 5]);
  return { positions, normals: positions.map((x) => Math.sign(x)), indices, topology: { kind: 'sleeve', axis: 'y' } };
}
