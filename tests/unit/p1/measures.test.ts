import { describe, expect, it } from 'vitest';
import { countInside, densityRatios, meanCompression, percentile } from '../../helpers/meshMeasures';

/** vec4 corners and triangles of the cube from -1 to 1. */
const corners = new Float32Array(32);
for (let i = 0; i < 8; i++) corners.set([i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1, 0], i * 4);
const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
const cube = new Uint32Array(faces.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]));

const points = (...list: number[][]) => new Float32Array(list.flatMap(([x, y, z]) => [x!, y!, z!, 0]));

function lattice(n: number, spacing: number): Float32Array {
  const list: number[][] = [];
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      for (let z = 0; z < n; z++) list.push([x * spacing, y * spacing, z * spacing]);
    }
  }
  return points(...list);
}

describe('countInside', () => {
  it('counts only the points inside a closed mesh', () => {
    const inside = points([0, 0, 0], [0.9, -0.9, 0.3], [-0.5, 0.2, -0.99]);
    const outside = points([1.1, 0, 0], [-1.1, 0, 0], [0, 2, 0], [0, 0, -1.01]);
    expect(countInside(corners, cube, inside, 0.3)).toBe(3);
    expect(countInside(corners, cube, outside, 0.3)).toBe(0);
  });
});

describe('densityRatios', () => {
  it('is 1 inside a lattice at rest spacing and lower at its corner', () => {
    const ratios = densityRatios(lattice(7, 0.0125), 0.0125);
    const centre = 3 * 49 + 3 * 7 + 3;
    expect(ratios[centre]).toBeCloseTo(1, 4);
    expect(ratios[0]).toBeLessThan(0.6);
  });

  it('rises when the lattice is squeezed, past any neighbour limit', () => {
    const ratios = densityRatios(lattice(9, 0.008), 0.0125);
    expect(ratios[4 * 81 + 4 * 9 + 4]).toBeGreaterThan(3);
  });
});

describe('statistics', () => {
  it('ignores ratios below 1 in the mean compression', () => {
    expect(meanCompression([0.5, 1.2, 1, 1.4])).toBeCloseTo(0.15, 10);
    expect(meanCompression([])).toBe(0);
  });

  it('takes the nearest-rank percentile', () => {
    const values = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile(values, 0.95)).toBe(95);
  });
});
