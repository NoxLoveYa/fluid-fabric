// Part S7b: the fluid of the CPU simulation, on the object alone or on the object with its fabric.

import { describe, expect, it } from 'vitest';
import { FLUID_IDS } from '../../../src/contracts/settings';
import type { PointerPhase, Vec3 } from '../../../src/contracts/simulation';
import { wipeDistance } from '../../../src/sim/fluid/params';
import { FluidPointers } from '../../../src/sim/fluid/pointers';
import { restStateOf, Scene } from './scene';

/** The highest density of all but the densest hundredth of the particles, as a share of the rest density. */
function densest(scene: Scene): number {
  const density = scene.world.fluid.densities().sort((a, b) => a - b);
  return density[Math.floor(density.length * 0.99)] ?? 0;
}

describe('CPU fluid', () => {
  // An elastic lump is squeezed by its springs, so jelly may be denser.
  const bounds = { ink: 1.25, water: 1.25, glue: 1.4, jelly: 1.7 };
  it.each(FLUID_IDS)('%s stays finite, outside the object and near its rest density for 10 seconds', async (fluid) => {
    const scene = await Scene.of('knot', { 'pour.fluid': fluid });
    scene.pour([0.3, 0.2, 0]);
    let most = 0;
    for (let second = 1; second <= 10; second++) {
      scene.run(60);
      if (second === 5) scene.stopPour();
      most = Math.max(most, scene.world.fluid.live);
      expect(densest(scene), `density after ${second} s`).toBeLessThan(bounds[fluid]);
      expect(scene.deepestParticle(), `particle in the object after ${second} s`).toBeGreaterThan(0);
    }
    expect(most).toBeGreaterThan(200);
    expect(scene.particles().every(Number.isFinite)).toBe(true);
  }, 120_000);

  it('recycles the oldest particle when the budget is full', async () => {
    const scene = await Scene.of('knot');
    scene.budget = 100;
    scene.pour([0.3, 0.2, 0]);
    scene.run(180);
    // Full, less the few that have just soaked away into the net.
    expect(scene.last.liveParticles).toBeGreaterThan(90);
    expect(scene.last.liveParticles).toBeLessThanOrEqual(100);
    // The newest are still at the nozzle, above the place that the pointer names.
    const nozzle = scene.last.nozzle!.position;
    const p = scene.particles();
    let near = Infinity;
    for (let i = 0; i < p.length; i += 4) {
      near = Math.min(near, Math.hypot(p[i]! - nozzle[0], p[i + 1]! - nozzle[1], p[i + 2]! - nozzle[2]));
    }
    expect(near).toBeLessThan(0.1);
    scene.budget = 40;
    scene.run(1);
    expect(scene.last.liveParticles).toBeLessThanOrEqual(40);
  }, 60_000);

  it('is cleared by a reset of the fluid, and by nothing else', async () => {
    const scene = await Scene.of('knot');
    scene.pour([0.3, 0.2, 0]);
    scene.run(30);
    scene.stopPour();
    const poured = scene.last.liveParticles;
    expect(poured).toBeGreaterThan(0);
    for (const scope of ['stains', 'fabric'] as const) {
      scene.world.command({ type: 'reset', scope });
      expect(scene.run(1).liveParticles).toBeGreaterThan(0);
    }
    scene.world.command({ type: 'reset', scope: 'fluid' });
    expect(scene.run(1).liveParticles).toBe(0);
    expect(scene.last.nozzle).toBeNull();
    // A pour that was held through the reset has been let go.
    scene.pour([0.3, 0.2, 0]);
    scene.run(10);
    scene.world.command({ type: 'reset', scope: 'all' });
    expect(scene.run(1).liveParticles).toBe(0);
    scene.run(10, [scene.sample('pour', 'move', [0.3, 0.2, 0], [0, 0, -1])]);
    expect(scene.last.liveParticles).toBe(0);
  }, 60_000);

  it('loses the particles under the brush of the wipe tool', async () => {
    const scene = await Scene.of('knot');
    scene.pour([0.3, 0.2, 0]);
    scene.run(30);
    scene.stopPour();
    const poured = scene.last.liveParticles;
    scene.run(1, [scene.sample('wipe', 'down', [3, 0, 0], [0, 0, -1])]);
    // A particle or two may soak away or fall out in this frame on their own.
    expect(scene.last.liveParticles).toBeGreaterThan(poured - 3);
    scene.settings['tool.radius'] = 2;
    scene.world.applySettings({ ...scene.settings });
    scene.run(1, [scene.sample('wipe', 'move', [0.3, 0.2, 0], [0, 0, -1])]);
    scene.run(1);
    expect(scene.last.liveParticles).toBe(0);
    expect(scene.finite()).toBe(true);
  }, 60_000);

  it('wipes all along a fast stroke, not only where a tick saw the pointer', async () => {
    const { field } = await restStateOf('knot');
    const pointers = new FluidPointers();
    // Above the object, so that no ray hits it: a pointer that jumps from left to right of the place in the middle.
    const eye: Vec3 = [0, 1.55, 3];
    const to = (phase: PointerPhase, x: number) => pointers.handle([
      { pointerId: 1, tool: 'wipe', phase, pressure: 1, origin: eye, direction: [x / Math.hypot(x, 3), 0, -3 / Math.hypot(x, 3)] },
    ]);
    const missed = (ticks: number) => wipeDistance(pointers.brush(field, 0.1, ticks)!, 0, 1.55, 0);
    to('down', -1);
    expect(missed(2)).toBeGreaterThan(0.5);
    to('move', 1);
    // A frame without a tick keeps the start of the stroke.
    expect(missed(0)).toBeCloseTo(0, 6);
    expect(missed(2)).toBeCloseTo(0, 6);
    expect(missed(2)).toBeGreaterThan(0.5);
  });
});

describe('broken CPU fluid', () => {
  it('raises unstable for bad numbers, and not for particles that leave the scene', async () => {
    const scene = await Scene.of('knot');
    scene.pour([0.3, 0.2, 0]);
    scene.run(60);
    const { fluid } = scene.world;
    const { position, mass } = fluid['particles'];
    const live = [...mass.keys()].filter((s) => mass[s]! > 0);
    expect(live.length).toBeGreaterThan(120);
    for (const s of live.slice(0, 10)) position[s * 3 + 1] = -100;
    expect(scene.run(1).unstable).toBe(false);
    expect(fluid.bad).toBe(0);
    for (const s of live.slice(10, 111)) position[s * 3] = NaN;
    expect(scene.run(1).unstable).toBe(true);
    expect(fluid.bad).toBe(101);
  }, 60_000);
});