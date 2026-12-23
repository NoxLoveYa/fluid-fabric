import { describe, expect, it } from 'vitest';
import { FABRIC_TYPES } from '../../../src/contracts/settings';
import { TEAR_CHARACTERS, tearLimits } from '../../../src/sim/fabric/tearing/character';
import { cutCells, type CutGrid, type CutPoint } from '../../../src/sim/fabric/tearing/cutPath';
import { SNAPSHOT_SLOTS, TearHistory, UNDO_STEPS } from '../../../src/sim/fabric/tearing/history';
import { freePieces, STATE_BITS } from '../../../src/sim/fabric/tearing/pieces';

describe('tear limits', () => {
  it('grow with the strength setting and keep a rip above the pretension', () => {
    for (const type of FABRIC_TYPES) {
      let last = 0;
      for (const strength of [0, 0.25, 0.5, 0.75, 1]) {
        const { limit, carry, stop } = tearLimits(strength, TEAR_CHARACTERS[type]);
        expect(limit).toBeGreaterThan(last);
        expect(carry).toBeGreaterThanOrEqual(1.45);
        expect(stop).toBeGreaterThan(limit);
        last = limit;
      }
    }
  });
});

const GRID: CutGrid = { cells: [16, 32], closedV: true, cellSize: [0.02, 0.02] };
const hit = (i: number, j: number, position = [i * 0.02, j * 0.02, 0] as [number, number, number]): CutPoint => ({
  at: [i, j], position,
});

/** Whether each cell of a path shares a side with the one before, around the seams too. */
function joined(path: readonly number[], [around, along]: readonly [number, number]): boolean {
  return path.every((cell, k) => {
    if (k === 0) return true;
    const near = (a: number, b: number, size: number) => Math.min(Math.abs(a - b), size - Math.abs(a - b));
    const before = path[k - 1]!;
    return near(cell % around, before % around, around) + near(Math.floor(cell / around), Math.floor(before / around), along) === 1;
  });
}

describe('cut path', () => {
  it('walks from hit to hit one side at a time', () => {
    const path = cutCells(hit(2.5, 3.5), hit(7.2, 6.9), GRID);
    expect(path[0]).toBe(3 * 16 + 2);
    expect(path.at(-1)).toBe(6 * 16 + 7);
    expect(path).toHaveLength(5 + 3 + 1);
    expect(joined(path, GRID.cells)).toBe(true);
  });

  it('takes the short way over a seam', () => {
    const path = cutCells(hit(15.5, 0.5, [0, 0, 0]), hit(1.5, 0.5, [0.04, 0, 0]), GRID);
    expect(path).toEqual([15, 0, 1]);
  });

  it('cuts only the new cell after a jump, or onto another strand', () => {
    expect(cutCells(hit(1, 1, [0, 0, 0]), hit(2.5, 1.5, [1, 0, 0]), GRID)).toEqual([16 + 2]);
    expect(cutCells(hit(1, 1, [0, 0, 0]), hit(1.5, 15.5, [0.02, 0, 0]), GRID)).toEqual([15 * 16 + 1]);
    expect(cutCells(null, hit(4.5, 2.5), GRID)).toEqual([2 * 16 + 4]);
  });
});

describe('undo history', () => {
  it('adds a step for a stroke that tore, once', () => {
    const history = new TearHistory();
    expect(history.begin()).toBe(0);
    expect(history.depth).toBe(0);
    expect(history.commit(history.serial)).toBe(true);
    expect(history.commit(history.serial)).toBe(false);
    expect(history.depth).toBe(1);
    expect(history.undo()).toBe(0);
    expect(history.undo()).toBeNull();
  });

  it('gives no step to a stroke that tore nothing, and takes its slot back', () => {
    const history = new TearHistory();
    history.begin();
    history.begin();
    expect(history.depth).toBe(0);
    history.commit(history.serial);
    expect(history.depth).toBe(1);
    expect(history.begin()).toBe(0);
  });

  it('keeps a step for each of two strokes whose tears are reported after both began', () => {
    const history = new TearHistory();
    const first = { slot: history.begin(), serial: history.serial };
    const second = { slot: history.begin(), serial: history.serial };
    expect(history.commit(first.serial)).toBe(true);
    expect(history.commit(second.serial)).toBe(true);
    expect(history.depth).toBe(2);
    expect([history.undo(), history.undo()]).toEqual([second.slot, first.slot]);
  });

  it('drops the report of a stroke that a later one has passed, and of one that was undone', () => {
    const history = new TearHistory();
    history.begin();
    const first = history.serial;
    history.begin();
    const second = history.serial;
    expect(history.commit(second)).toBe(true);
    expect(history.commit(first)).toBe(false);
    history.begin();
    history.undo();
    expect(history.commit(history.serial)).toBe(false);
  });

  it('never writes over a step, however many strokes tear nothing', () => {
    const history = new TearHistory();
    const steps = Array.from({ length: UNDO_STEPS }, () => {
      const slot = history.begin();
      history.commit(history.serial);
      return slot;
    });
    for (let i = 0; i < 2 * SNAPSHOT_SLOTS; i++) expect(steps).not.toContain(history.begin());
    expect(history.depth).toBe(UNDO_STEPS);
  });

  it('keeps the last steps without ever writing over one', () => {
    const history = new TearHistory();
    const slots: number[] = [];
    for (let i = 0; i < UNDO_STEPS + 3; i++) {
      slots.push(history.begin());
      history.commit(history.serial);
    }
    expect(history.depth).toBe(UNDO_STEPS);
    expect(slots.slice(-UNDO_STEPS)).not.toContain(history.begin());
    expect(Math.max(...slots)).toBeLessThan(SNAPSHOT_SLOTS);
    const restored = Array.from({ length: UNDO_STEPS }, () => history.undo());
    expect(restored).toEqual(slots.slice(-UNDO_STEPS).reverse());
    expect(history.undo()).toBeNull();
  });
});

describe('free pieces', () => {
  const [around, rows] = [8, 10];
  /** Breaks all threads that leave the rectangle of vertices from (i0, j0) to (i1, j1). */
  function island(state: Uint32Array, i0: number, j0: number, i1: number, j1: number): void {
    for (let i = i0; i <= i1; i++) {
      state[(j0 - 1) * around + i]! |= STATE_BITS.alongV;
      state[j1 * around + i]! |= STATE_BITS.alongV;
    }
    for (let j = j0; j <= j1; j++) {
      state[j * around + i0 - 1]! |= STATE_BITS.alongU;
      state[j * around + i1]! |= STATE_BITS.alongU;
    }
  }

  for (const closedV of [true, false]) {
    it(`finds what is cut loose on ${closedV ? 'a closed tube' : 'an open grid'}, once`, () => {
      const grid = { cells: [around, closedV ? rows : rows - 1] as const, rows, closedV };
      const state = new Uint32Array(around * rows);
      expect(freePieces(state, grid)).toBeNull();
      island(state, 2, 3, 3, 4);
      const free = freePieces(state, grid)!;
      expect([...free.keys()].filter((v) => free[v])).toEqual([3 * around + 2, 3 * around + 3, 4 * around + 2, 4 * around + 3]);
      free.forEach((one, v) => one && (state[v]! |= STATE_BITS.free));
      expect(freePieces(state, grid)).toBeNull();
    });
  }
});
