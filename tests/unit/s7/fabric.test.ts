// Part S7a: the CPU fabric at rest, under the tools, tearing, cutting and undo. No browser.

import { describe, expect, it } from 'vitest';
import type { PointerSample, Vec3 } from '../../../src/contracts/simulation';
import { FABRIC_OFFSET } from '../../../src/geometry/fabricGrid';
import { DEAD } from '../../../src/simCpu/fabric/solver';
import { BUILT_IN } from '../s1/meshes';
import { Scene } from './scene';

const LONG = 120_000;

function cells(scene: Scene): number[] {
  return [...scene.world.fabric.state.keys()].filter((v) => (scene.world.fabric.state[v]! & DEAD) !== 0);
}

/** How many groups of cells that share a side there are. */
function groups(scene: Scene, dead: number[]): number {
  const { columns, rows } = scene.world.fabric;
  const left = new Set(dead);
  let count = 0;
  while (left.size > 0) {
    count++;
    const queue = [left.values().next().value!];
    left.delete(queue[0]!);
    while (queue.length > 0) {
      const v = queue.pop()!;
      const x = v % columns;
      const y = (v - x) / columns;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const next = ((y + dy + rows) % rows) * columns + ((x + dx + columns) % columns);
        if (left.delete(next)) queue.push(next);
      }
    }
  }
  return count;
}

describe.each(['knot', 'sphere'] as const)('CPU fabric on the %s', (name) => {
  it('rests outside the object without drifting', async () => {
    const scene = await Scene.of(name);
    scene.run(60);
    const before = Array.from(scene.world.fabric.position);
    scene.run(120);
    const after = scene.world.fabric.position;
    expect(scene.finite()).toBe(true);
    expect(Math.max(...before.map((x, i) => Math.abs(x - after[i]!)))).toBeLessThan(0.002);
    for (let v = 0; v < scene.world.fabric.count; v++) expect(scene.distanceToObject(v)).toBeGreaterThan(-FABRIC_OFFSET);
    expect(scene.last.tornCells).toBe(0);
  }, LONG);

  it('makes a broad tent under a pull and springs home after it', async () => {
    const scene = await Scene.of(name);
    const target = scene.openVertex();
    const start = scene.vertex(target.vertex);
    scene.grab(target, 0.3, 60);
    const end = scene.vertex(target.vertex);
    const wanted = start.map((p, k) => p + target.normal[k]! * 0.3);
    expect(Math.hypot(...end.map((p, k) => p - wanted[k]!))).toBeLessThan(0.05);
    let raised = 0;
    for (let v = 0; v < scene.world.fabric.count; v++) {
      const height = scene.vertex(v).reduce((sum, p, k) => sum + (p - scene.home(v)[k]!) * target.normal[k]!, 0);
      if (height > 0.03) raised++;
    }
    // Not a needle: many vertices follow.
    expect(raised).toBeGreaterThan(25);
    expect(scene.last.tornCells).toBe(0);
    scene.release();
    scene.run(120);
    expect(scene.farthestFromHome()).toBeLessThan(0.01);
  }, LONG);

  it('tears a hole that grows under a long pull, and undo takes it back exactly', async () => {
    const scene = await Scene.of(name);
    const target = scene.openVertex();
    const state = scene.world.fabric.state;
    const whole = Array.from(state);
    const depths: number[] = [];
    const counts: number[] = [];
    let events = 0;
    const note = () => {
      counts.push(scene.last.tornCells);
      if (scene.last.depth !== undefined) depths.push(scene.last.depth);
      if (scene.last.torn) events++;
    };
    const at = scene.vertex(target.vertex);
    scene.run(1, [scene.sample('grab', 'down', at, [-target.normal[0], -target.normal[1], -target.normal[2]])]);
    note();
    // The camera of the drag looks across the pull.
    for (let i = 1; i <= 90; i++) {
      const to = at.map((p, k) => p + target.normal[k]! * Math.min(1, i / 30)) as unknown as Vec3;
      scene.run(1, [scene.sample('grab', 'move', to, target.side)]);
      note();
    }
    expect(scene.finite()).toBe(true);
    expect(scene.last.tornCells).toBeGreaterThan(0);
    expect(events).toBeGreaterThan(0);
    expect(depths).toContain(1);
    // Over several frames, not at once.
    expect(new Set(counts).size).toBeGreaterThan(2);

    scene.release();
    scene.world.command({ type: 'undoTear' });
    expect(Array.from(state)).toEqual(whole);
    scene.run(150);
    expect(scene.farthestFromHome()).toBeLessThan(0.01);
    expect(scene.last.tornCells).toBe(0);
  }, LONG);

  it('cuts a connected line of cells on the near side only', async () => {
    const scene = await Scene.of(name);
    const { vertex, normal, side } = scene.openVertex();
    const at = scene.vertex(vertex);
    const inward: Vec3 = [-normal[0], -normal[1], -normal[2]];
    const stroke: PointerSample[] = [];
    for (let i = -6; i <= 6; i++) {
      const to = at.map((p, k) => p + side[k]! * i * 0.018) as unknown as Vec3;
      stroke.push(scene.sample('cut', i === -6 ? 'down' : i === 6 ? 'up' : 'move', to, inward));
    }
    for (const sample of stroke) scene.run(1, [sample]);
    scene.run(3);
    const dead = cells(scene);
    expect(dead.length).toBeGreaterThanOrEqual(3);
    expect(groups(scene, dead)).toBe(1);
    // Nothing behind the object, on the far side of the pressed place.
    for (const v of dead) {
      const depth = scene.vertex(v).reduce((sum, p, k) => sum + (p - at[k]!) * inward[k]!, 0);
      expect(depth).toBeLessThan(0.15);
    }
    scene.world.command({ type: 'undoTear' });
    scene.run(1);
    expect(cells(scene)).toHaveLength(0);
  }, LONG);
});

describe('CPU fabric on a closed tube', () => {
  // The coarse grid of lite bridges the inner side of a bend unless the solver gives its long threads more room.
  it('lies close to the knot', async () => {
    const scene = await Scene.of('knot');
    scene.run(60);
    let most = 0;
    for (let v = 0; v < scene.world.fabric.count; v++) most = Math.max(most, scene.distanceToObject(v));
    expect(most).toBeLessThan(0.06);
  }, LONG);
});

describe.each(BUILT_IN)('random pulls on the %s', (name) => {
  it('stay finite for a minute', async () => {
    const scene = await Scene.of(name, { 'fabric.tearStrength': 0.2 });
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let pull = 0; pull < 30; pull++) {
      scene.grab(scene.openVertex(Math.floor(random() * 40)), 0.2 + random(), 90);
      scene.release();
      if (pull % 10 === 9) scene.world.command({ type: 'undoTear' });
      scene.run(30);
    }
    expect(scene.finite()).toBe(true);
    expect(scene.world.fabric.bad).toBe(0);
  }, 600_000);
});
