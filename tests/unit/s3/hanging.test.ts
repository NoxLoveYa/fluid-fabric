import { describe, expect, it } from 'vitest';
import { hanging } from '../../e2e/s3/threads';

// A ball of radius 0.05 at depth 0.5, and a block of particles against the slab at height 0.
const particles = [0, -0.02, 0, 0.02, 0, -0.5, 0, 0.05];
const none: number[] = [];

describe('hanging', () => {
  it('stops at a gap', () => {
    const seen = hanging({ particles, a: none, b: none }, 0, 1, [1], () => 0.4);
    expect(seen.length).toBeCloseTo(0.04, 2);
    expect(seen).toMatchObject({ narrowest: 0, held: 0 });
  });

  it('follows a string over the gap, and reads its width', () => {
    const seen = hanging({ particles, a: [0, -0.02, 0, 0.005], b: [0, -0.5, 0, 0] }, 0, 1, [1], () => 0.4);
    expect(seen.length).toBeCloseTo(0.55, 2);
    expect(seen.narrowest).toBeCloseTo(0.01, 2);
    expect(seen.held).toBe(1);
  });
});
