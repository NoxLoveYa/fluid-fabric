// Part S8f: jelly on the CPU. It lands as one lump and stays up on the knot, and what is drawn of it quivers.

import { describe, expect, it } from 'vitest';
import type { PointerPhase, SimTool, Vec3 } from '../../../src/contracts/simulation';
import { Scene } from './scene';

/** The camera that the stage starts with, on a canvas of 1280 by 720: the eye and the ray through a pixel. */
const EYE: Vec3 = [0.7, 0.9, 2.9];
const unit = (v: readonly number[]) => v.map((a) => a / Math.hypot(...v)) as unknown as Vec3;
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const FORWARD = unit(EYE.map((a) => -a));
const RIGHT = unit(cross(FORWARD, [0, 1, 0]));
const UP = cross(RIGHT, FORWARD);
function ray(px: number, py: number): Vec3 {
  const t = Math.tan((20 * Math.PI) / 180);
  const x = ((px / 1280) * 2 - 1) * t * (16 / 9), y = (1 - (py / 720) * 2) * t;
  return unit([0, 1, 2].map((k) => FORWARD[k]! + RIGHT[k]! * x + UP[k]! * y));
}

/** Holds a tool at a pixel for so many frames. */
function act(scene: Scene, tool: SimTool, phase: PointerPhase, px: number, py: number, frames = 1): void {
  const direction = ray(px, py);
  scene.run(frames, [{ pointerId: 1, tool, phase, pressure: 1, origin: EYE, direction }]);
}

/** Pours jelly for a second on a steep place of the upper strand, then waits three. Returns the particles poured. */
async function poured(seed: Parameters<typeof Scene.of>[1] = {}): Promise<{ scene: Scene; count: number }> {
  const scene = await Scene.of('knot', { 'pour.fluid': 'jelly', ...seed });
  act(scene, 'pour', 'down', 690, 215, 60);
  const count = scene.last.liveParticles;
  act(scene, 'pour', 'up', 690, 215, 180);
  return { scene, count };
}

/** The share of the particles that is in the largest group of those closer than one and a half spacings. */
function largest(p: Float32Array): number {
  const left = new Set(Array.from({ length: p.length / 4 }, (_, i) => i * 4));
  const count = left.size;
  let most = 0;
  while (left.size > 0) {
    const group = [left.values().next().value!];
    left.delete(group[0]!);
    for (let k = 0; k < group.length; k++) {
      const a = group[k]!;
      for (const b of left) {
        if (Math.hypot(p[a]! - p[b]!, p[a + 1]! - p[b + 1]!, p[a + 2]! - p[b + 2]!) >= 0.045) continue;
        left.delete(b);
        group.push(b);
      }
    }
    most = Math.max(most, group.length);
  }
  return most / count;
}

/** How many of the particles are still up on the upper strand. */
const up = (p: Float32Array) => p.filter((y, i) => i % 4 === 1 && y > 0.35).length;

/** The mean way from where the solver has the particles to where they are drawn. */
function lag(scene: Scene): Vec3 {
  const { particles, output } = scene.world.fluid;
  const p = scene.particles();
  const sum: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < output.count; i++) {
    const s = particles.slot[i]! * 3;
    for (let k = 0; k < 3; k++) sum[k] = sum[k]! + (p[i * 4 + k]! - particles.position[s + k]!) / output.count;
  }
  return sum;
}

describe('CPU jelly', () => {
  it('lands as one lump and stays on the upper strand, and slides off when nothing sticks', async () => {
    const { scene, count } = await poured();
    expect(count).toBeGreaterThan(100);
    expect(up(scene.particles()) / count, 'share still up after 4 s').toBeGreaterThan(0.8);
    expect(largest(scene.particles()), 'share in one lump').toBeGreaterThan(0.95);
    const dry = await poured({ 'fluid.jelly.stickiness': 0 });
    expect(up(dry.scene.particles()) / dry.count, 'share still up without stickiness').toBeLessThan(0.2);
  }, 60_000);

  it('quivers after a pull, dents under a poke, and then rests, all in what is drawn', async () => {
    const { scene } = await poured();
    act(scene, 'grab', 'down', 765, 232, 4);
    for (let i = 1; i <= 8; i++) act(scene, 'grab', 'move', 765 + 12 * i, 232 - 7 * i);
    scene.run(20);
    act(scene, 'grab', 'up', 861, 176);
    const trace = Array.from({ length: 110 }, () => (scene.run(1), lag(scene)));
    // Swings along the way it goes farthest: each time the lag turns round by more than 3 mm.
    const axis = unit([...trace.reduce((far, v) => (Math.hypot(...v) > Math.hypot(...far) ? v : far))]);
    let [turns, way, far] = [0, 1, 0];
    for (const v of trace) {
      const value = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
      if ((value - far) * way > 0) far = value;
      else if (Math.abs(value - far) > 0.003) [turns, way, far] = [turns + 1, -way, value];
    }
    expect(turns, 'turns of the lag').toBeGreaterThanOrEqual(3);
    expect(Math.max(...trace.slice(-10).map((v) => Math.hypot(...v))), 'lag at rest').toBeLessThan(0.002);

    act(scene, 'poke', 'down', 690, 225, 20);
    // The mean way between drawn and solver: single particles of a lump at rest are up to 2 cm apart.
    const dented = () => {
      const { particles, output } = scene.world.fluid;
      const p = scene.particles();
      let sum = 0;
      for (let i = 0; i < output.count; i++) {
        const s = particles.slot[i]! * 3;
        sum += Math.hypot(...[0, 1, 2].map((k) => p[i * 4 + k]! - particles.position[s + k]!));
      }
      return sum / output.count;
    };
    expect(dented(), 'dent under the finger').toBeGreaterThan(0.01);
    act(scene, 'poke', 'up', 690, 225, 90);
    expect(dented(), 'no dent left').toBeLessThan(0.004);
  }, 60_000);
});
