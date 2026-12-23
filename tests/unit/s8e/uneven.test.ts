// Part S8e: fluid runs straight down the grid lines of an object, and a stain must not end on one of them.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TIER_SPECS } from '../../../src/contracts/quality';
import { defaultSettings } from '../../../src/contracts/settings';
import type { FabricGrid } from '../../../src/geometry/fabricGrid';
import { CpuMaps } from '../../../src/simCpu/coupling/maps/maps';
import { uneven } from '../../../src/simCpu/coupling/maps/uneven';
import type { FabricSolver } from '../../../src/simCpu/fabric/solver';

/** An open sleeve of about the size of the one on the sphere. */
const [AROUND, ALONG] = [128, 64];
const WORLD = [6.2, 3.1] as const;

/** A run of fluid straight down one column of cells, from a tenth of the sleeve to nine tenths. */
function run(column: number): CpuMaps {
  const grid = { cells: [AROUND, ALONG], closedV: false, uvWorldSize: WORLD } as unknown as FabricGrid;
  const fabric = { columns: AROUND, cellRows: ALONG, state: new Uint32Array(AROUND * ALONG) };
  const maps = new CpuMaps(fabric as unknown as FabricSolver, grid, TIER_SPECS.low);
  maps.plan(defaultSettings(), [0, -1, 0], 1 / 60);
  for (let y = 0.1 * ALONG; y < 0.9 * ALONG; y += 0.25) {
    maps.deposit(Math.floor(y) * AROUND + column, 0, y % 1, 1e-6, 0, false);
  }
  return maps;
}

/**
 * The share of the rows whose edge of the film, on the left and on the right, is within 0.025 world units of one
 * column: 1 for a straight edge. Columns are counted from the far side of the run.
 */
function straight(maps: CpuMaps, column: number): number[] {
  const { width, height, film } = maps;
  const from = column * maps.texels - width / 2;
  const sides: [number[], number[]] = [[], []];
  for (let y = Math.ceil(0.2 * height); y < 0.8 * height; y++) {
    let first = -1, last = -1;
    for (let x = 0; x < width; x++) {
      if (film[(y * width + ((x + from + width) % width)) * 4 + 3]! <= 0) continue;
      if (first < 0) first = x;
      last = x;
    }
    expect(first, `row ${y} is wet`).toBeGreaterThanOrEqual(0);
    sides[0].push(first);
    sides[1].push(last);
  }
  const near = 0.025 / (WORLD[0] / width);
  return sides.map((edge) => {
    const median = [...edge].sort((a, b) => a - b)[edge.length >> 1]!;
    return edge.filter((x) => Math.abs(x - median) <= near).length / edge.length;
  });
}

describe('uptake of the fabric', () => {
  it('gives a straight run a ragged outline, also across the seam, and keeps its volume', () => {
    for (const column of [40, 0]) {
      const maps = run(column);
      const [left, right] = straight(maps, column);
      expect((left! + right!) / 2, `column ${column}`).toBeLessThan(0.6);
      let film = 0;
      for (let i = 3; i < maps.film.length; i += 4) film += maps.film[i]!;
      expect(film * maps.texelArea / maps.ledger.received).toBeCloseTo(1, 4);
    }
  });

  it('has no seam, and pushes nothing over an open end', () => {
    for (let k = 0; k <= 50; k++) {
      const at = k / 50;
      // Around, and along when the rows close: the two sides of the seam move alike.
      const [left, right] = [uneven(0, at, ...WORLD, false), uneven(1 - 1e-9, at, ...WORLD, false)];
      expect(Math.abs((((left[0] - right[0]) % 1) + 1.5) % 1 - 0.5)).toBeLessThan(1e-6);
      expect(left[1]).toBeCloseTo(right[1], 6);
      const [low, high] = [uneven(at, 0, ...WORLD, true), uneven(at, 1 - 1e-9, ...WORLD, true)];
      expect(Math.abs((((low[1] - high[1]) % 1) + 1.5) % 1 - 0.5)).toBeLessThan(1e-6);
      for (const v of [0, 0.002, 0.5, 0.998, 1]) {
        const [, moved] = uneven(at, v, ...WORLD, false);
        expect(moved).toBeGreaterThanOrEqual(0);
        expect(moved).toBeLessThanOrEqual(1);
      }
    }
  });

  it('has the same patches on the GPU and the CPU', () => {
    const code = (path: string) => readFileSync(new URL(`../../../src/${path}`, import.meta.url), 'utf8');
    const numbers = (text: string) => ['PATCH', 'GRAIN', 'LONG'].map((name) => {
      const found = new RegExp(`const ${name} = (?:vec2f\\(|\\[)?([\\d., ]+)`).exec(text)![1]!;
      return found.split(',').map(Number);
    });
    expect(numbers(code('simCpu/coupling/maps/uneven.ts'))).toEqual(numbers(code('sim/coupling/maps/uneven.wgsl')));
  });
});
