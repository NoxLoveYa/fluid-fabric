// Part S7c: poke, blow, a tilted world, pause, slow motion and hover on the CPU fabric.

import { describe, expect, it } from 'vitest';
import type { PointerSample, Vec3 } from '../../../src/contracts/simulation';
import { Scene } from './scene';

const LONG = 120_000;
const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe.each(['poke', 'blow'] as const)('the %s tool', (tool) => {
  it('pushes loose fabric in without tearing it, and lets it spring back', async () => {
    const scene = await Scene.of('statue');
    const { vertex, normal } = scene.loosestVertex();
    const at = scene.vertex(vertex);
    scene.run(30, [scene.sample(tool, 'down', at, add([0, 0, 0], normal, -1))]);
    expect(dot(add(scene.vertex(vertex), at, -1), normal)).toBeLessThan(-0.02);
    expect(scene.last.tornCells).toBe(0);
    expect(scene.finite()).toBe(true);
    scene.run(150, [scene.sample(tool, 'up', at, add([0, 0, 0], normal, -1))]);
    expect(Math.hypot(...add(scene.vertex(vertex), at, -1))).toBeLessThan(0.01);
  }, LONG);
});

describe('the CPU fabric', () => {
  it('slides a little downhill in a tilted world and stays on the object', async () => {
    const scene = await Scene.of('sphere');
    const mean = () => {
      let sum = 0;
      for (let v = 0; v < scene.world.fabric.count; v++) sum += scene.vertex(v)[0];
      return sum / scene.world.fabric.count;
    };
    const before = mean();
    scene.run(120, [], { gravity: [9.8, 0, 0] });
    expect(mean() - before).toBeGreaterThan(0.001);
    for (let v = 0; v < scene.world.fabric.count; v++) expect(scene.distanceToObject(v)).toBeGreaterThan(-0.012);
    expect(scene.farthestFromHome()).toBeLessThan(0.2);
    expect(scene.last.tornCells).toBe(0);
  }, LONG);

  it('stands still while paused, in the middle of a rip, and goes on after it', async () => {
    const scene = await Scene.of('knot', { 'fabric.type': 'latex' });
    const target = scene.openVertex(3);
    scene.grab(target, 1.2, 40);
    const torn = scene.last.tornCells;
    expect(torn).toBeGreaterThan(0);
    const { position, state } = scene.world.fabric;
    const [where, words] = [position.slice(), state.slice()];
    const paused = { ticks: 0, seconds: 1 / 60, timeScale: 0 };
    scene.run(30, [scene.sample('grab', 'move', [0, 0, 0], [0, 0, -1])], paused);
    expect(position).toEqual(where);
    expect(state).toEqual(words);
    expect(scene.last.changed).toBe(false);
    scene.run(10);
    expect(position).not.toEqual(where);
    expect(scene.finite()).toBe(true);
  }, LONG);

  it('follows a pull more slowly in slow motion', async () => {
    const scene = await Scene.of('knot');
    const target = scene.openVertex();
    const at = scene.vertex(target.vertex);
    const slow = { timeScale: 0.1, cameraForward: target.side };
    scene.run(1, [scene.sample('grab', 'down', at, add([0, 0, 0], target.normal, -1))], slow);
    const move: PointerSample = scene.sample('grab', 'move', add(at, target.normal, 0.5), target.side);
    scene.run(1, [move], slow);
    scene.run(29, [], slow);
    // 30 frames of a tenth of the time, at 3 per second at most.
    const moved = Math.hypot(...add(scene.vertex(target.vertex), at, -1));
    expect(moved).toBeGreaterThan(0.05);
    expect(moved).toBeLessThan(0.17);
    scene.run(30, [], { cameraForward: target.side });
    expect(Math.hypot(...add(scene.vertex(target.vertex), at, -1))).toBeGreaterThan(0.45);
  }, LONG);

  it('is not touched by a hovering pointer, which still reports what it is over', async () => {
    const scene = await Scene.of('sphere');
    const target = scene.openVertex();
    const at = scene.vertex(target.vertex);
    const where = scene.world.fabric.position.slice();
    const hover = scene.sample('grab', 'hover', at, add([0, 0, 0], target.normal, -1));
    const { hits } = scene.run(1, [hover]);
    expect(hits).toHaveLength(1);
    scene.run(10);
    expect(Math.max(...where.map((x, i) => Math.abs(x - scene.world.fabric.position[i]!)))).toBeLessThan(0.002);
  }, LONG);
});
