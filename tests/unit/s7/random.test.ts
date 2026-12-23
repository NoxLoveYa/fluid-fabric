// Part S7a: many random pulls, tears and undos on every object must not break the CPU fabric.

import { describe, expect, it } from 'vitest';
import { BUILT_IN } from '../s1/meshes';
import { Scene } from './scene';

describe.each(BUILT_IN)('random pulls on the %s', (name) => {
  it('stay finite', async () => {
    const scene = await Scene.of(name, { 'fabric.tearStrength': 0.2 });
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let torn = 0;
    for (let pull = 0; pull < 8; pull++) {
      scene.grab(scene.openVertex(Math.floor(random() * 40)), 0.2 + random(), 45);
      torn = Math.max(torn, scene.last.tornCells);
      scene.release();
      if (pull % 4 === 3) scene.world.command({ type: 'undoTear' });
      scene.run(20);
    }
    expect(torn).toBeGreaterThan(0);
    expect(scene.finite()).toBe(true);
    expect(scene.world.fabric.bad).toBe(0);
  }, 600_000);
});
