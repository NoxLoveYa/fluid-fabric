// Part S7h: the worker lowers its own particle budget when its frames do not fit into real time.

import { describe, expect, it, vi } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/contracts/settings';
import { createHost } from '../../../src/simCpu/host';
import { FEWEST, ParticleCap } from '../../../src/simCpu/particleCap';
import type { FrameBuffers, FromWorker } from '../../../src/simCpu/protocol';
import { CpuWorld, type WorldResult } from '../../../src/simCpu/world';
import { restStateOf, Scene } from './scene';

const ASKED = 4096;

/**
 * Seconds of pouring on a machine that needs `fixed` ms for a tick and `each` ms for every thousand particles, with 20%
 * of noise: the cap after every frame of two ticks.
 */
function caps(cap: ParticleCap, seconds: number, fixed: number, each: number, asked = ASKED, live = 3800): number[] {
  return Array.from({ length: seconds * 60 }, (_, frame) => {
    live = Math.min(cap.limit(asked), live + 11);
    const noise = 1 + 0.2 * Math.sin(frame * 12.9898);
    cap.measure(2 * (fixed + (each * live) / 1000) * noise, 2, 1 / 60, live, asked);
    return cap.limit(asked);
  });
}

/** How often the cap goes the other way than before. */
function turns(history: readonly number[]): number {
  let [last, count] = [0, 0];
  for (let i = 1; i < history.length; i++) {
    const way = Math.sign(history[i]! - history[i - 1]!);
    if (way !== 0 && last !== 0 && way !== last) count++;
    if (way !== 0) last = way;
  }
  return count;
}

describe('particle cap of the worker', () => {
  it('lowers on a slow machine until the ticks keep up with real time, and then holds', () => {
    // 9.5 ms a tick with 3,800 particles, where a tick stands for 8.3 ms.
    const history = caps(new ParticleCap(), 60, 2, 2);
    expect(history[120]!).toBeLessThan(3000);
    // Within the share of a tick that the work may take, so simulated time does not fall behind.
    expect(2 + (2 * history.at(-1)!) / 1000).toBeLessThan(0.82 * (1000 / 120));
    expect(history.at(-1)!).toBeGreaterThan(1800);
    expect(turns(history)).toBeLessThanOrEqual(1);
  });

  it('leaves a fast machine alone', () => {
    expect(new Set(caps(new ParticleCap(), 10, 2, 0.8))).toEqual(new Set([ASKED]));
  });

  it('does not react to one slow frame', () => {
    const cap = new ParticleCap();
    // Just below the limit.
    caps(cap, 3, 2, 1);
    cap.measure(500, 3, 0.5, 3800, ASKED);
    expect(new Set(caps(cap, 3, 2, 1))).toEqual(new Set([ASKED]));
  });

  it('comes back slowly when there is room, and never goes above the budget or below its floor', () => {
    const cap = new ParticleCap();
    const slow = caps(cap, 30, 2, 20).at(-1)!;
    expect(slow).toBe(FEWEST);
    const back = caps(cap, 40, 1, 0.5, ASKED, FEWEST);
    expect(back[60]!).toBe(FEWEST);
    expect(back[600]!).toBeLessThan(3000);
    expect(back.at(-1)!).toBe(ASKED);
    expect(turns(back)).toBe(0);
    expect(cap.limit(900)).toBe(900);
    expect(caps(new ParticleCap(), 10, 2, 20, 900, 900).at(-1)!).toBe(900);
  });

  it('takes the oldest particles away, those that new ones would replace next', async () => {
    const scene = await Scene.of('sphere', { 'pour.radius': 0.06 });
    scene.pour([0.1, 0.72, 0.2]);
    scene.run(30);
    scene.stopPour();
    const { fluid } = scene.world;
    const { mass } = fluid.particles;
    const alive = () => Array.from(mass.keys()).filter((s) => mass[s]! > 0);
    const before = alive();
    const most = before.length - 100;
    scene.run(1, [], { keep: most });
    const after = alive();
    expect(after.length).toBeLessThanOrEqual(most);
    // The slots fill in order here, so the oldest are the first.
    expect(after[0]!).toBeGreaterThanOrEqual(before[100]!);
  }, 60_000);

  /**
   * The worker's handler with a clock that says every frame took 40 ms, in front of a world that reports 4,000 particles
   * and does no work: the budget that it hands to the world after 3 s.
   */
  async function keptSlowly(settings: Partial<Settings>): Promise<number | undefined> {
    const frame = vi.spyOn(CpuWorld.prototype, 'frame').mockReturnValue({ changed: false, liveParticles: 4000 } as WorldResult);
    let [time, calls] = [0, 0];
    let buffers: FrameBuffers;
    const handle = createHost((message: FromWorker) => {
      if (message.type === 'failed') throw new Error(message.message);
      buffers = message.buffers;
    }, () => (calls++ % 2 ? (time += 40) : time));
    handle({
      type: 'load', state: structuredClone(await restStateOf('sphere')), tier: 'lite', seed: 1,
      settings: { ...defaultSettings(), ...settings },
    });
    for (let i = 0; i < 180; i++) {
      handle({
        type: 'frame', buffers: buffers!, settings: null,
        input: {
          ticks: 2, seconds: 1 / 60, timeScale: 1, gravity: [0, -9.8, 0], cameraForward: [0, 0, -1], iterations: 1,
          maxParticles: ASKED, pointers: [],
        },
      });
    }
    const kept = frame.mock.lastCall![0].keep;
    frame.mockRestore();
    return kept;
  }

  it('is timed by the worker, and off when the quality is fixed', async () => {
    expect(await keptSlowly({})).toBeLessThan(2500);
    expect(await keptSlowly({ 'quality.tier': 'low' })).toBeUndefined();
  }, 60_000);
});
