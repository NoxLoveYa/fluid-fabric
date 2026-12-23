import { expect, it } from 'vitest';
import { levelsOf, QualityController, TierProbe } from '../../../src/app/qualityController';
import { createRandom } from '../../../src/app/randomise';

const FRAME = 1 / 60;
const random = createRandom(3);
const noise = (spread: number) => 1 + (random() * 2 - 1) * spread;
const create = () => {
  const levels = levelsOf('medium');
  const controller = new QualityController(levels);
  return { levels, controller, at: () => levels.indexOf(controller.level) };
};
/** Runs for some seconds and returns the levels it moved to. `gpu` tells the time for the current level. */
function run({ controller, at }: ReturnType<typeof create>, seconds: number, gpu: ((level: number) => number) | null, interval = (_: number) => FRAME) {
  const moves: number[] = [];
  for (let time = 0; time < seconds;) {
    const delta = interval(at());
    if (controller.frame(delta, gpu ? gpu(at()) * noise(0.08) : null)) moves.push(at());
    time += delta;
  }
  return moves;
}

it('has levels in the documented order: pixel ratio, fluid scale, fabric iterations, particles', () => {
  const levels = levelsOf('high');
  const changed = levels.slice(1).map((level, i) => {
    const before = levels[i]!;
    const parts = [
      level.sharpness < before.sharpness && 'sharpness', level.fluidScale < before.fluidScale && 'fluidScale',
      level.budget.fabricIterations < before.budget.fabricIterations && 'fabricIterations',
      level.budget.maxLiveParticles < before.budget.maxLiveParticles && 'maxLiveParticles',
    ].filter(Boolean);
    expect(parts).toHaveLength(1);
    return parts[0];
  });
  expect([...new Set(changed)]).toEqual(['sharpness', 'fluidScale', 'fabricIterations', 'maxLiveParticles']);
  expect(changed).toEqual([...changed].sort((a, b) => ['sharpness', 'fluidScale', 'fabricIterations', 'maxLiveParticles'].indexOf(a as string)
    - ['sharpness', 'fluidScale', 'fabricIterations', 'maxLiveParticles'].indexOf(b as string)));
});

it('steps down one at a time under load, and back up in the reverse order when the load is gone', () => {
  const scene = create();
  const last = scene.levels.length - 1;
  expect(run(scene, 30, () => 25)).toEqual(Array.from({ length: last }, (_, i) => i + 1));
  expect(run(scene, 90, () => 4)).toEqual(Array.from({ length: last }, (_, i) => last - 1 - i));
});

it('waits half a second before a step down and five seconds before a step up', () => {
  const scene = create();
  run(scene, 1.5, () => 10);
  expect(run(scene, 0.4, () => 30)).toEqual([]);
  expect(run(scene, 0.6, () => 30)).toEqual([1]);
  expect(run(scene, 5.5, () => 5)).toEqual([]);
  expect(run(scene, 1.5, () => 5)).toEqual([0]);
});

it('does not swing when one level is too much and the next one looks easy', () => {
  const scene = create();
  // Level 1 is over the budget, and level 2 is at 60% of it.
  const moves = run(scene, 600, (level) => [24, 18.5, 10, 9, 8, 7, 6][level] ?? 6);
  expect(moves).toEqual([1, 2, 1, 2]);
  // The scene gets easier, so the better levels are tried again.
  expect(run(scene, 60, (level) => [12, 9, 5][level] ?? 4)).toEqual([1, 0]);
});

it('stays where it is between the two limits, and ignores single long frames', () => {
  const scene = create();
  expect(run(scene, 60, () => 14)).toEqual([]);
  const other = create();
  let frame = 0;
  expect(run(other, 60, null, () => (++frame % 90 === 0 ? 0.3 : FRAME))).toEqual([]);
});

it('works with frame intervals, and tries a refused step less and less often', () => {
  const scene = create();
  // A display with 60 Hz that shows every second frame on the two best levels.
  const moves = run(scene, 900, null, (level) => (level < 2 ? 2 : 1) * FRAME * noise(0.02));
  expect(moves.slice(0, 2)).toEqual([1, 2]);
  expect(Math.max(...moves)).toBe(2);
  // After 60, 120, 240 and 480 seconds, and not every six seconds.
  expect(moves.length).toBeLessThanOrEqual(2 + 2 * 4);
});

it('goes back to the best level when the display itself is slow', () => {
  const scene = create();
  run(scene, 60, null, () => 1 / 30);
  expect(scene.at()).toBe(0);
  expect(run(scene, 300, null, () => 1 / 30)).toEqual([]);
});

it('picks a tier once, after a short measurement', () => {
  const pick = (gpu: number | null, interval = FRAME) => {
    const probe = new TierProbe();
    let seconds = 0;
    for (;;) {
      const tier = probe.frame(interval, gpu);
      seconds += interval;
      if (tier) return { tier, seconds };
    }
  };
  expect(pick(2.5)).toMatchObject({ tier: 'high' });
  expect(pick(9)).toMatchObject({ tier: 'medium' });
  expect(pick(40)).toMatchObject({ tier: 'low' });
  expect(pick(null)).toMatchObject({ tier: 'medium' });
  expect(pick(null, 1 / 240)).toMatchObject({ tier: 'high' });
  expect(pick(null, 1 / 20)).toMatchObject({ tier: 'low' });
  expect(pick(9).seconds).toBeCloseTo(1.55, 1);
});
