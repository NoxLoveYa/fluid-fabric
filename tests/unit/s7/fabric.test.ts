// Part S7a: the CPU fabric at rest, under the tools, tearing, cutting and undo. No browser.

import { describe, expect, it } from 'vitest';
import type { PointerSample, Vec3 } from '../../../src/contracts/simulation';
import { FABRIC_OFFSET } from '../../../src/geometry/fabricGrid';
import { FabricContact } from '../../../src/simCpu/coupling/fabric';
import { DEAD } from '../../../src/simCpu/fabric/solver';
import { NEAR_FABRIC, type Particles, SIDE_SHIFT } from '../../../src/simCpu/fluid/particles';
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

// The coarse grid of lite and its one pass per tick leave long threads that bridge a bend of the knot, and that sag off
// the sphere under their own weight, unless the solver allows for it. The GPU on High stands 0.02 and 0.037 off.
describe.each([['knot', 0.06], ['sphere', 0.05]] as const)('CPU fabric on the %s at rest', (name, limit) => {
  it('lies close to it', async () => {
    const scene = await Scene.of(name);
    scene.run(150);
    let most = 0;
    for (let v = 0; v < scene.world.fabric.count; v++) most = Math.max(most, scene.distanceToObject(v));
    expect(most).toBeLessThan(limit);
  }, LONG);
});

describe('CPU ink on a surface that is pulled out from under it', () => {
  /** The speed of a resting particle above a surface that leaves along its normal at `pace`, after the friction. */
  function follows(pace: number): number {
    // Where writeCoupling puts the friction, the grip and the speed that shears, of the first fluid.
    const numbers = new Float32Array(28);
    [numbers[21], numbers[26], numbers[27]] = [0.1, 0.9, 2];
    const inner = 1 / 120;
    const contact = {
      numbers, inner, cell: [0], corner: [0, 1, 2], weight: [1 / 3, 1 / 3, 1 / 3], surface: [0, 0, 0, 0, 0, 1],
      fabric: {
        position: new Float32Array(12),
        previous: Float32Array.from({ length: 12 }, (_, k) => (k % 4 === 2 ? pace * inner : 0)),
        push: new Float32Array(9),
      },
    };
    const particles = {
      live: 1, bits: [NEAR_FABRIC | (1 << SIDE_SHIFT)], share: [1], slot: [0], v: [0, 0, 0], velocity: [0, 0, 0],
    };
    FabricContact.prototype.velocity.call(
      contact as unknown as FabricContact, particles as unknown as Particles, [], inner,
    );
    return -particles.v[2]! / pace;
  }

  it('goes with the surface, unless the surface is flung', () => {
    expect(follows(1)).toBeCloseTo(0.9, 4);
    expect(follows(4)).toBeCloseTo(0.1, 4);
  });
});
