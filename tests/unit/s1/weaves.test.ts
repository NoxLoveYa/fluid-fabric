import { describe, expect, it } from 'vitest';
import { FABRIC_TYPES } from '../../../src/contracts/settings';
import { COVERAGE_STEPS, WEAVE_TILE_SIZE } from '../../../src/contracts/weave';
import { buildWeaveTile } from '../../../src/geometry/weaveTile';

const size = WEAVE_TILE_SIZE;

describe.each(FABRIC_TYPES)('%s tile', (type) => {
  const { data, coverage } = buildWeaveTile(type);

  it('has a coverage that rises from 0 to 1', () => {
    expect(data).toHaveLength(size * size * 4);
    expect(coverage).toHaveLength(COVERAGE_STEPS);
    expect(coverage[0]).toBe(0);
    expect(coverage.at(-1)).toBe(1);
    expect(coverage.every((value, i) => i === 0 || value >= coverage[i - 1]!)).toBe(true);
  });

  // In distance and motif, the step over the edge is no larger than the steps right next to it. Height and direction
  // switch wherever the nearest thread changes, inside the tile as well as on its edge.
  it('repeats without a visible step', () => {
    let worst = 0;
    for (const channel of [0, 3]) {
      const column = (x: number, y: number) => data[(y * size + x) * 4 + channel]!;
      for (const at of [column, (x: number, y: number) => column(y, x)]) {
        for (let i = 0; i < size; i++) {
          const seam = Math.abs(at(0, i) - at(size - 1, i));
          const beside = Math.max(Math.abs(at(1, i) - at(0, i)), Math.abs(at(size - 1, i) - at(size - 2, i)));
          worst = Math.max(worst, seam - beside);
        }
      }
    }
    expect(worst).toBeLessThanOrEqual(2);
  });
});

describe('tiles', () => {
  const tiles = new Map(FABRIC_TYPES.map((type) => [type, buildWeaveTile(type)]));
  const shares = (type: (typeof FABRIC_TYPES)[number]) => {
    const { data } = tiles.get(type)!;
    let thread = 0;
    let motif = 0;
    for (let i = 0; i < data.length; i += 4) {
      thread += data[i] === 0 ? 1 : 0;
      motif += data[i + 3] === 255 ? 1 : 0;
    }
    return { thread: thread / (size * size), motif: motif / (size * size) };
  };

  it('closes latex completely', () => {
    expect(shares('latex').thread).toBe(1);
  });

  it('gives only lace a dense motif, beside an open net', () => {
    expect(shares('lace').motif).toBeGreaterThan(0.1);
    expect(shares('lace').motif).toBeLessThan(0.5);
    for (const type of FABRIC_TYPES) if (type !== 'lace') expect(shares(type).motif).toBe(0);
  });
});
