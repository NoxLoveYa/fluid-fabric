import { describe, expect, it } from 'vitest';
import { sumPasses } from '../../../src/gpu/timing';
import { innerStep, TickClock } from '../../../src/sim/frame';

describe('TickClock', () => {
  it('gives two ticks for a frame at 60 Hz, without drift', () => {
    const clock = new TickClock();
    for (let frame = 0; frame < 600; frame++) expect(clock.advance(1 / 60, 1)).toBe(2);
  });

  it('keeps the rest of a short frame for the next one', () => {
    const clock = new TickClock();
    expect([clock.advance(1 / 240, 1), clock.advance(1 / 240, 1)]).toEqual([0, 1]);
  });

  it('drops the ticks of a frame that is too long, and never catches up', () => {
    const clock = new TickClock();
    expect([clock.advance(1, 1), clock.advance(0, 1)]).toEqual([3, 0]);
  });

  it('gives none while paused, and none for the paused time afterwards', () => {
    const clock = new TickClock();
    expect([clock.advance(1 / 60, 0), clock.advance(1 / 60, 1)]).toEqual([0, 2]);
  });

  it('shortens the inner step for slow motion', () => {
    expect(innerStep(0.25, 2, 3)).toBeCloseTo(innerStep(1, 2, 3) / 4, 12);
  });
});

describe('sumPasses', () => {
  it('sums the passes of a label and takes the total from the first begin to the last end', () => {
    const stamps = new BigUint64Array([1_000_000n, 1_200_000n, 1_300_000n, 1_400_000n, 1_500_000n, 2_000_000n]);
    const { total, parts } = sumPasses(['fabric', 'fabric', 'output'], stamps);
    expect(total).toBeCloseTo(1, 9);
    expect(parts['fabric']).toBeCloseTo(0.3, 9);
    expect(parts['output']).toBeCloseTo(0.5, 9);
  });
});
