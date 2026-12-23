// Part S7d: what the fluid of the CPU simulation leaves on the fabric and the object, and the wipe that takes it away.

import { describe, expect, it } from 'vitest';
import { FILM_SIZE } from '../../../src/simCpu/coupling/objectFilm';
import { createHost } from '../../../src/simCpu/host';
import type { FrameBuffers, FromWorker } from '../../../src/simCpu/protocol';
import { defaultSettings } from '../../../src/contracts/settings';
import { HALF_EXTENT } from '../../../src/geometry/distanceField';
import type { Vec3 } from '../../../src/contracts/simulation';
import { type CpuMaps, NUMBERS, STAIN_FULL } from '../../../src/simCpu/coupling/maps/maps';
import { DEAD } from '../../../src/simCpu/fabric/solver';
import { restStateOf, Scene } from './scene';

const LONG = 90_000;
/** The top of the fabric over the knot, and the way the fluid falls on it. */
const TOP: Vec3 = [0, 0.89, 0];
const DOWN: Vec3 = [0, -1, 0];

const pourDown = (scene: Scene, frames: number): void => {
  scene.run(1, [scene.sample('pour', 'down', TOP, DOWN)]);
  scene.run(frames - 1);
  scene.run(1, [scene.sample('pour', 'up', TOP, DOWN)]);
};

/** Sum of one channel of a map. */
function total(map: Float32Array, channels: number, channel: number): number {
  let sum = 0;
  for (let i = channel; i < map.length; i += channels) sum += map[i]!;
  return sum;
}

const filmVolume = (maps: CpuMaps) => total(maps.film, 4, 3) * maps.texelArea;
const stained = (maps: CpuMaps) => maps.stain.filter((value, i) => i % 4 === 3 && value > 0.05).length;
const empty = (map: Float32Array) => map.every((value) => value === 0);

describe('CPU maps', () => {
  it('leaves a stain on knit that spreads and dries, and loses neither water nor pigment', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'knit' });
    const { maps, film } = scene.world.traces;
    pourDown(scene, 90);
    // Until the particles have soaked away.
    scene.run(600);
    const early = { stained: stained(maps), film: filmVolume(maps) };
    expect(early.stained).toBeGreaterThan(20);
    expect(total(maps.moisture, 2, 0)).toBeGreaterThan(1);
    scene.run(3000);

    const { ledger } = maps;
    const volume = maps.numbers[NUMBERS.volume]!;
    const { ring } = (scene.world.fluid as unknown as { emitter: { ring: { used: number } } }).emitter;
    const held = scene.world.fluid.particles.mass.reduce((sum, mass) => sum + mass, 0);
    // What the particles lost is what the maps received, apart from the few that fell out of the scene.
    expect((held + ledger.received / volume) / ring.used).toBeGreaterThan(0.95);
    expect((held + ledger.received / volume) / ring.used).toBeLessThan(1.001);
    const water = filmVolume(maps) + ledger.absorbed + ledger.evaporated + ledger.removed;
    expect(water / ledger.received).toBeCloseTo(1, 2);
    const strength = scene.settings['fluid.ink.stainStrength'];
    const pigment = (total(maps.stain, 4, 3) + (total(maps.film, 4, 3) * strength) / STAIN_FULL) * maps.texelArea
      + ledger.saturated;
    expect(pigment / ((ledger.received * strength) / STAIN_FULL)).toBeCloseTo(1, 1);

    expect(stained(maps)).toBeGreaterThan(early.stained);
    expect(filmVolume(maps)).toBeLessThan(early.film * 0.5);
    for (const map of [maps.stain, maps.film, maps.moisture, scene.world.fabric.position]) {
      expect(map.every(Number.isFinite)).toBe(true);
    }
    expect(maps.stain.every((value) => value >= 0 && value <= 1.001)).toBe(true);
    expect(film.data.some((value) => value > 0)).toBe(true);
  }, LONG);

  it('leaves no stain in latex, and only film on it', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'latex' });
    const { maps } = scene.world.traces;
    pourDown(scene, 90);
    scene.run(30);
    expect(filmVolume(maps)).toBeGreaterThan(0);
    // Nothing goes into it. What dries on top leaves its pigment there, as on the GPU.
    expect(maps.ledger.absorbed).toBe(0);
    expect(empty(maps.moisture)).toBe(true);
  }, LONG);

  it('hangs wet cloth lower, and dry again after a reset of the stains', async () => {
    const settings = { 'fabric.type': 'knit', 'pour.fluid': 'water' } as const;
    const wet = await Scene.of('knot', settings);
    const dry = await Scene.of('knot', settings);
    pourDown(wet, 120);
    // Without the particles, so that only the weight of the maps is left.
    wet.world.command({ type: 'reset', scope: 'fluid' });
    wet.run(60);
    dry.run(182);
    let sag = 0;
    for (let v = 0; v < wet.world.fabric.count; v++) sag = Math.max(sag, dry.vertex(v)[1] - wet.vertex(v)[1]);
    expect(sag).toBeGreaterThan(0.002);

    const { maps, film } = wet.world.traces;
    expect(film.data.some((value) => value > 0)).toBe(true);
    wet.world.command({ type: 'reset', scope: 'stains' });
    expect([maps.stain, maps.film, maps.moisture].every(empty)).toBe(true);
    expect(film.data.every((value) => value === 0)).toBe(true);
    expect(wet.world.fabric.weight.every((value) => value === 0)).toBe(true);
  }, LONG);

  it('keeps nothing in torn cells', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'latex' });
    const { maps } = scene.world.traces;
    pourDown(scene, 90);
    expect(filmVolume(maps)).toBeGreaterThan(0);
    for (let i = -6; i <= 6; i++) {
      const phase = i === -6 ? 'down' : i === 6 ? 'up' : 'move';
      scene.run(1, [scene.sample('cut', phase, [i * 0.025, TOP[1], 0], DOWN)]);
    }
    scene.run(10);
    const { columns, cellRows, state } = scene.world.fabric;
    let dead = 0;
    let kept = 0;
    for (let cell = 0; cell < columns * cellRows; cell++) {
      if (!(state[cell]! & DEAD)) continue;
      dead++;
      for (let y = 0; y < maps.texels; y++) {
        const t = (Math.floor(cell / columns) * maps.texels + y) * maps.width + (cell % columns) * maps.texels;
        for (let x = t; x < t + maps.texels; x++) kept += maps.film[x * 4 + 3]! + maps.moisture[x * 2]!;
      }
    }
    expect(dead).toBeGreaterThan(0);
    expect(kept).toBe(0);
  }, LONG);

  it('wipes what is under the pointer, and nothing else', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'knit' });
    const { maps } = scene.world.traces;
    pourDown(scene, 90);
    scene.run(30);
    const before = { film: filmVolume(maps), stain: total(maps.stain, 4, 3), live: scene.last.liveParticles };
    const wipe = (at: Vec3) => {
      scene.run(1, [scene.sample('wipe', 'down', at, DOWN)]);
      scene.run(20);
      scene.run(1, [scene.sample('wipe', 'up', at, DOWN)]);
    };
    // Far to the side: the ray meets neither the fluid nor the wet fabric.
    wipe([3, 0, 0]);
    // Some soak away by themselves in this time.
    expect(scene.last.liveParticles).toBeGreaterThan(before.live * 0.8);
    expect(total(maps.stain, 4, 3)).toBeGreaterThan(before.stain * 0.99);
    const beside = filmVolume(maps);
    const radius = scene.settings['tool.radius'];
    const near = (x: number, y: number, z: number, deep = 0.1) =>
      y > TOP[1] - deep && Math.hypot(x - TOP[0], z - TOP[2]) < 0.6 * radius;
    /** One channel of a map over the cells that the brush covers well. */
    const underBrush = (map: Float32Array, channels: number, channel: number) => {
      const { columns, cellRows } = scene.world.fabric;
      let sum = 0;
      for (let cell = 0; cell < columns * cellRows; cell++) {
        if (!near(...scene.vertex(cell))) continue;
        for (let y = 0; y < maps.texels; y++) {
          const t = (Math.floor(cell / columns) * maps.texels + y) * maps.width + (cell % columns) * maps.texels;
          for (let x = t; x < t + maps.texels; x++) sum += map[x * channels + channel]!;
        }
      }
      return sum;
    };
    // The trace on the object shows through the weave, so it has to go as well.
    const onObject = () => {
      const { data } = scene.world.traces.film;
      const step = (2 * HALF_EXTENT) / FILM_SIZE;
      let sum = 0;
      for (let i = 0; i < data.length / 4; i++) {
        const at = [i % FILM_SIZE, Math.floor(i / FILM_SIZE) % FILM_SIZE, Math.floor(i / FILM_SIZE ** 2)];
        const [x, y, z] = at.map((k) => (k + 0.5) * step - HALF_EXTENT) as [number, number, number];
        // The object lies under the fabric, so its trace is looked for a little deeper.
        if (near(x, y, z, 0.2)) sum += data[i * 4 + 3]!;
      }
      return sum;
    };
    const coveredObject = onObject();
    expect(coveredObject).toBeGreaterThan(0);
    const covered = underBrush(maps.moisture, 2, 0);
    const coveredStain = underBrush(maps.stain, 4, 3);
    expect(covered).toBeGreaterThan(0);
    wipe(TOP);
    // Nothing is left under the brush, and the rest stays.
    const p = scene.particles();
    let under = 0;
    for (let i = 0; i < p.length; i += 4) if (near(p[i]!, p[i + 1]!, p[i + 2]!)) under++;
    expect(under).toBe(0);
    expect(onObject()).toBeLessThan(coveredObject * 0.05);
    // Particles beside the brush mark the fabric a little away from themselves (uneven.ts), some of it under the brush.
    expect(underBrush(maps.moisture, 2, 0)).toBeLessThan(covered * 0.07);
    expect(underBrush(maps.stain, 4, 3)).toBeLessThan(coveredStain * 0.3);
    expect(scene.last.liveParticles).toBeGreaterThan(0);
    expect(filmVolume(maps)).toBeGreaterThan(beside * 0.5);
  }, LONG);
});

describe('a reset while paused', () => {
  it('clears all four maps over the next frames', async () => {
    let buffers!: FrameBuffers;
    const handle = createHost((message: FromWorker) => {
      if (message.type === 'failed') throw new Error(message.message);
      buffers = message.buffers;
    });
    handle({ type: 'load', state: await restStateOf('knot'), settings: defaultSettings(), tier: 'lite', seed: 1 });
    const frame = (ticks: number, phase?: 'down') => handle({
      type: 'frame', settings: null, buffers,
      input: {
        ticks, seconds: 1 / 60, timeScale: 1, gravity: [0, -9.8, 0], cameraForward: DOWN, iterations: 1,
        pointers: phase ? [{
          pointerId: 1, tool: 'pour', phase, pressure: 1, origin: [TOP[0], TOP[1] + 3, TOP[2]], direction: DOWN,
        }] : [],
      },
    });
    const written = () => [buffers.stainMap, buffers.filmMap, buffers.moistureMap, buffers.objectFilm]
      .map((map) => map.some((value) => value !== 0));
    frame(2, 'down');
    for (let i = 0; i < 120; i++) frame(2);
    expect(written()).toEqual([true, true, true, true]);
    handle({ type: 'command', command: { type: 'reset', scope: 'all' } });
    for (let i = 0; i < 4; i++) frame(0);
    expect(written()).toEqual([false, false, false, false]);
  }, LONG);
});