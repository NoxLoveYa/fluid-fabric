import { describe, expect, it } from 'vitest';
import { blockPoints } from '../../../proto/block';
import { cellCounts, CONSTRAINT_OFFSETS, gridTriangles, patchGrid, PRETENSION, tubeGrid } from '../../../proto/geometry/fabricGrid';
import { knotCentreLine, TUBE_RADIUS } from '../../../proto/geometry/knot';
import { openingClearance, threadHalfWidth, weaveCells } from '../../../proto/geometry/weave';
import { commandsAt, DRAG_SPEED } from '../../../proto/script';
import { latticeSums } from '../../../proto/sim/params';

describe('fabric grid', () => {
  it('gives every vertex of the closed tube all six constraints', () => {
    const grid = tubeGrid(16, 64);
    expect(grid.rest.every((length) => length > 0)).toBe(true);
    expect(gridTriangles(grid).length).toBe(16 * 64 * 6);
    expect(cellCounts(grid)).toEqual([16, 64]);
  });

  it('gives every vertex outside the hems a spring to its place', () => {
    const grid = patchGrid(8, 0.7);
    const anchored = Array.from({ length: 64 }, (_, v) => grid.anchors[v * 4 + 3]! * grid.positions[v * 4 + 3]!);
    expect(anchored.filter((w) => w === 1)).toHaveLength(36);
  });

  it('pins the border of the patch and drops constraints that leave it', () => {
    const grid = patchGrid(8, 0.7);
    const pinned = Array.from({ length: 64 }, (_, v) => grid.positions[v * 4 + 3]).filter((w) => w === 0);
    expect(pinned).toHaveLength(28);
    const last = 63 * CONSTRAINT_OFFSETS.length;
    expect(Array.from(grid.rest.subarray(last, last + 6))).toEqual([0, 0, 0, 0, 0, 0]);
    expect(grid.rest[0]).toBeCloseTo(0.1 / PRETENSION, 6);
  });

  it('refuses axes that the four-colour bending pass cannot split', () => {
    expect(() => patchGrid(10, 1)).toThrow();
  });
});

describe('weave', () => {
  it('matches the contract: a diamond centre is open, a thread is not', () => {
    const half = threadHalfWidth(0.11, 1, 1);
    expect(half).toBeCloseTo(0.11, 10);
    expect(openingClearance(Math.SQRT1_2, 0, 'fishnet', 0.085, half, 1, 1)).toBeCloseTo((Math.SQRT1_2 - 0.11) * 0.0425, 10);
    expect(openingClearance(0, 0, 'fishnet', 0.085, half, 1, 1)).toBeLessThan(0);
    expect(openingClearance(1, 0, 'latex', 0.085, half, 1, 1)).toBeLessThan(0);
  });

  it('keeps at least three repeats', () => {
    expect(weaveCells([0.85, 0.1], 0.085)).toEqual([10, 3]);
  });
});

describe('script', () => {
  it('drags at the drag speed and repeats', () => {
    const at = (time: number) => commandsAt('g2', time).grab!.offset;
    for (let time = 0.2; time < 2; time += 0.01) {
      const [a, b] = [at(time), at(time + 1e-4)];
      const speed = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 1e-4;
      // A step over a turning point of the triangle wave measures less.
      expect(speed).toBeLessThanOrEqual(DRAG_SPEED + 1e-6);
    }
    expect(at(0.7)).toEqual(at(0.7));
    const moved = Math.hypot(...at(0.31).map((v, i) => v - at(0.3)[i]!));
    expect(moved / 0.01).toBeCloseTo(DRAG_SPEED, 6);
  });

  it('releases the grab between the drags of the long run', () => {
    expect(commandsAt('g7', 0.5).grab).toBeNull();
    expect(commandsAt('g7', 3).grab).not.toBeNull();
    expect(commandsAt('g7', 7).grab).toBeNull();
  });
});

describe('fill block and rest density', () => {
  it('fills the asked count and leaves the knot free', () => {
    const points = blockPoints({ min: [-0.3, -0.3, -0.3], columns: [40, 40], count: 20000, aroundKnot: true }, 0.015);
    expect(points).toHaveLength(20000);
    const centre = knotCentreLine(512).points;
    const nearest = Math.min(...points.slice(0, 2000).map((p) => Math.min(...centre.map((c) => Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2])))));
    expect(nearest).toBeGreaterThan(TUBE_RADIUS);
  });

  it('has a rest density that does not depend on the spacing', () => {
    expect(latticeSums(0.0125).density).toBeCloseTo(latticeSums(0.0155).density, 8);
    expect(latticeSums(0.0125).density).toBeGreaterThan(5);
  });
});
