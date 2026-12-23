// The fluid on the fabric in the worker: what passes, what it loads and what it drags along.

import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../../src/contracts/simulation';
import { CROSSED, REACHED_OBJECT } from '../../../src/simCpu/fluid/particles';
import { Scene } from './scene';

const LONG = 60_000;
/** The top of the fabric over the knot, and the way the ink falls on it. */
const TOP: Vec3 = [0, 0.89, 0];
const DOWN: Vec3 = [0, -1, 0];

function shares(scene: Scene): { live: number; onFabric: number; behind: number; reached: number; crossed: number } {
  const { particles, output } = scene.world.fluid;
  const contact = output.arrays.particleContact;
  const out = { live: output.count, onFabric: 0, behind: 0, reached: 0, crossed: 0 };
  for (let i = 0; i < output.count; i++) {
    if (contact[i * 4]! < 0) out.behind++;
    out.onFabric += contact[i * 4 + 1]!;
  }
  for (let s = 0; s < particles.capacity; s++) {
    if (!(particles.mass[s]! > 0)) continue;
    if (particles.flags[s]! & REACHED_OBJECT) out.reached++;
    if (particles.flags[s]! & CROSSED) out.crossed++;
  }
  return out;
}

const pourDown = (scene: Scene, frames: number, at = TOP): void => {
  scene.run(1, [scene.sample('pour', 'down', at, DOWN)]);
  scene.run(frames - 1);
};

describe('CPU fluid on the fabric', () => {
  it('keeps ink outside closed latex, which runs off and sags the sheet', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'latex' });
    const dry = await Scene.of('knot', { 'fabric.type': 'latex' });
    pourDown(scene, 180);
    dry.run(180);
    const after = shares(scene);
    expect(after.live).toBeGreaterThan(300);
    expect(after.onFabric / after.live).toBeGreaterThan(0.8);
    expect(after.behind).toBe(0);
    expect(after.reached).toBe(0);
    let sag = 0;
    for (let v = 0; v < scene.world.fabric.count; v++) sag = Math.max(sag, dry.vertex(v)[1] - scene.vertex(v)[1]);
    expect(sag).toBeGreaterThan(0.01);

    const height = () => {
      const p = scene.particles();
      let sum = 0;
      for (let i = 1; i < p.length; i += 4) sum += p[i]!;
      return sum / (p.length / 4);
    };
    scene.stopPour();
    const before = height();
    scene.run(120);
    expect(height()).toBeLessThan(before - 0.1);
    expect(shares(scene).behind).toBe(0);
    scene.world.command({ type: 'reset', scope: 'all' });
    expect(scene.world.fabric.weight.every((w) => w === 0)).toBe(true);
  }, LONG);

  it('lets some ink through fishnet to the object, and keeps most outside', async () => {
    const scene = await Scene.of('knot');
    pourDown(scene, 180);
    const after = shares(scene);
    expect(after.reached / after.live).toBeGreaterThan(0.25);
    expect(after.crossed / after.live).toBeGreaterThan(0.15);
    // As on the GPU, where the film in the openings holds most of it.
    expect(after.behind / after.live).toBeLessThan(0.4);
  }, LONG);

  it('lets ink into a hole cut in latex', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'latex' });
    for (let i = -6; i <= 6; i++) {
      const phase = i === -6 ? 'down' : i === 6 ? 'up' : 'move';
      scene.run(1, [scene.sample('cut', phase, [i * 0.025, TOP[1], 0], DOWN)]);
    }
    expect(scene.run(3).tornCells).toBeGreaterThan(0);
    pourDown(scene, 180);
    const after = shares(scene);
    expect(after.reached / after.live).toBeGreaterThan(0.1);
  }, LONG);

  it('carries most of the ink up with a pulled net', async () => {
    const scene = await Scene.of('knot');
    let top = 0;
    let near = Infinity;
    for (let v = 0; v < scene.world.fabric.count; v++) {
      const [x, y, z] = scene.vertex(v);
      const d = Math.hypot(x, y - TOP[1], z);
      if (d < near) [near, top] = [d, v];
    }
    const at = scene.vertex(top);
    pourDown(scene, 60, at);
    scene.stopPour();
    scene.run(20);
    const { arrays, count } = scene.world.fluid.output;
    // The particles that rest on the net around the vertex that is grabbed.
    const picked: number[] = [];
    for (let i = 0; i < count; i++) {
      const [x, y, z] = arrays.particlePosition.subarray(i * 4, i * 4 + 3) as unknown as Vec3;
      if (arrays.particleContact[i * 4 + 1] === 1 && Math.hypot(x - at[0], z - at[2]) < 0.15 && Math.abs(y - at[1]) < 0.12) {
        picked.push(i);
      }
    }
    expect(picked.length).toBeGreaterThan(10);
    // The particles are sorted by cell in every substep, so they are followed by their slots.
    const slots = picked.map((i) => scene.world.fluid.particles.slot[i]!);
    const height = (slot: number) => scene.world.fluid.particles.position[slot * 3 + 1]!;
    const before = slots.map(height);
    scene.run(1, [scene.sample('grab', 'down', at, DOWN)]);
    for (let i = 1; i <= 20; i++) {
      scene.run(1, [scene.sample('grab', 'move', [at[0], at[1] + (0.3 * i) / 20, at[2]], [0, 0, -1])]);
    }
    scene.run(5);
    expect(scene.vertex(top)[1] - at[1]).toBeGreaterThan(0.2);
    const carried = slots.filter((slot, i) => height(slot) - before[i]! > 0.03).length;
    expect(carried / slots.length).toBeGreaterThan(0.5);
  }, LONG);
});
