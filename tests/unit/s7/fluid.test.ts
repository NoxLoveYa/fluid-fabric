// Part S7b: the fluid of the CPU simulation, on the object alone or on the object with its fabric.

import { describe, expect, it } from 'vitest';
import { FLUID_IDS } from '../../../src/contracts/settings';
import { Scene } from './scene';

/** The highest density of all but the densest hundredth of the particles, as a share of the rest density. */
function densest(scene: Scene): number {
  const density = scene.world.fluid.densities().sort((a, b) => a - b);
  return density[Math.floor(density.length * 0.99)] ?? 0;
}

describe('CPU fluid', () => {
  // An elastic lump is squeezed by its springs, so jelly may be denser.
  const bounds = { ink: 1.25, water: 1.25, glue: 1.4, jelly: 1.7 };
  it.each(FLUID_IDS)('%s stays finite, outside the object and near its rest density for 20 seconds', async (fluid) => {
    const scene = await Scene.of('knot', { 'pour.fluid': fluid });
    scene.pour([0.3, 0.2, 0]);
    let most = 0;
    for (let second = 1; second <= 20; second++) {
      scene.run(60);
      if (second === 6) scene.stopPour();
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
    expect(scene.last.liveParticles).toBe(100);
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

  it('does no harm when the wipe tool is used', async () => {
    const scene = await Scene.of('knot');
    scene.run(30, [scene.sample('wipe', 'down', [0.3, 0.2, 0], [0, 0, -1])]);
    expect(scene.last.liveParticles).toBe(0);
    expect(scene.finite()).toBe(true);
  }, 60_000);
});
