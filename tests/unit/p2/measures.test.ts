import { describe, expect, it } from 'vitest';
import { hangingReach, heightOnPatch, rowWidths, variation } from '../../perf/p2Measures';

const patch = { size: 1, vertices: 3 };
/** A flat patch at height 0; only the heights are read. */
const flat = new Float32Array(patch.vertices ** 2 * 4);
const column = (...heights: number[]) => new Float32Array(heights.flatMap((y) => [0, y, 0, 1]));
const noSprings = (count: number) => new Uint32Array(count * 16);
const reach = (points: Float32Array, springs: Uint32Array) =>
  hangingReach(points, new Array<number>(points.length / 4).fill(1), springs, flat, patch, 0.0125);

describe('hangingReach', () => {
  it('follows particles within reach of each other down from the patch', () => {
    expect(reach(column(0, -0.02, -0.04, -0.06), noSprings(4))).toBeCloseTo(0.06);
  });

  it('stops at a gap', () => {
    expect(reach(column(0, -0.02, -0.2), noSprings(3))).toBeCloseTo(0.02);
  });

  it('crosses a gap that a spring spans', () => {
    const springs = noSprings(3);
    // The first spring of slot 1 names slot 2.
    springs[16] = 0x80000002;
    expect(reach(column(0, -0.02, -0.2), springs)).toBeCloseTo(0.2);
  });

  it('is zero when nothing is on the patch', () => {
    expect(reach(column(-0.5, -0.52), noSprings(2))).toBe(0);
  });
});

describe('measures of the rope and the ball', () => {
  it('counts the covered pixels of each row', () => {
    expect(rowWidths([1, 1, 0, 0, 1, 0], 3)).toEqual([2, 1]);
  });

  it('divides the standard deviation by the mean', () => {
    expect(variation([4, 4, 4])).toBe(0);
    expect(variation([3, 5])).toBeCloseTo(0.25);
  });

  it('measures height above the patch', () => {
    expect(heightOnPatch(column(0, 0.05, 0.1), flat, patch)).toBeCloseTo(0.096);
  });
});
