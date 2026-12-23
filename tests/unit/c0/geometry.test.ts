import { describe, expect, it } from 'vitest';
import { COVERAGE_STEPS } from '../../../src/contracts/weave';
import { buildObject } from '../../../src/geometry';
import { buildWeaveTile } from '../../../src/geometry/weaveTile';

describe('knot', () => {
  it('is a closed tube inside the unit sphere whose triangles face outward', async () => {
    const { positions, normals, indices, topology } = await buildObject({ kind: 'knot' });
    let farthest = 0;
    for (let i = 0; i < positions.length; i += 3) {
      farthest = Math.max(farthest, Math.hypot(positions[i]!, positions[i + 1]!, positions[i + 2]!));
    }
    expect(farthest).toBeLessThanOrEqual(1);
    expect(farthest).toBeGreaterThan(0.99);

    // On a closed surface every directed edge occurs once, and its reverse once.
    const edges = new Set<string>();
    let inward = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
      for (const edge of [`${a}>${b}`, `${b}>${c}`, `${c}>${a}`]) edges.add(edge);
      const p = (vertex: number, k: number) => positions[vertex * 3 + k]!;
      const [e, f] = [[0, 1, 2].map((k) => p(b, k) - p(a, k)), [0, 1, 2].map((k) => p(c, k) - p(a, k))] as [number[], number[]];
      const face = [e[1]! * f[2]! - e[2]! * f[1]!, e[2]! * f[0]! - e[0]! * f[2]!, e[0]! * f[1]! - e[1]! * f[0]!];
      if (face.reduce((sum, value, k) => sum + value * normals[a * 3 + k]!, 0) <= 0) inward++;
    }
    expect(inward).toBe(0);
    expect(edges.size).toBe(indices.length);
    expect([...edges].every((edge) => edges.has(edge.split('>').reverse().join('>')))).toBe(true);
    expect(topology).toMatchObject({ kind: 'tube', radius: 0.138 });
  });

  it('is the only object so far', async () => {
    await expect(buildObject({ kind: 'sphere' })).rejects.toThrow('not built yet');
  });
});

describe('fishnet tile', () => {
  const tile = buildWeaveTile('fishnet');

  it('has a coverage that rises from 0 to 1', () => {
    expect(tile.coverage).toHaveLength(COVERAGE_STEPS);
    expect(tile.coverage[0]).toBe(0);
    expect(tile.coverage.at(-1)).toBe(1);
    expect(tile.coverage.every((value, i) => i === 0 || value >= tile.coverage[i - 1]!)).toBe(true);
    // Two families of threads with half width h (in halves of a cell) cover 1 - (1 - sqrt(2) h)^2.
    const h = 20 / (COVERAGE_STEPS - 1);
    expect(tile.coverage[20]).toBeCloseTo(1 - (1 - Math.SQRT2 * h) ** 2, 1);
  });

  it('repeats without a step in the distance', () => {
    const { data, size } = tile;
    for (let i = 0; i < size; i++) {
      expect(Math.abs(data[i * size * 4]! - data[(i * size + size - 1) * 4]!)).toBeLessThanOrEqual(2);
      expect(Math.abs(data[i * 4]! - data[((size - 1) * size + i) * 4]!)).toBeLessThanOrEqual(2);
    }
  });

  it('is the only weave so far', () => {
    expect(() => buildWeaveTile('lace')).toThrow('not built yet');
  });
});
