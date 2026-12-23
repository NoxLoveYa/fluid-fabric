import { describe, expect, it } from 'vitest';
import type { PointerPhase, PointerSample, SimTool } from '../../../src/contracts/simulation';
import type { DistanceField } from '../../../src/geometry/distanceField';
import { FluidPointers } from '../../../src/sim/fluid/pointers';

const sample = (phase: PointerPhase, tool: SimTool = 'pour'): PointerSample => ({
  pointerId: 1, phase, tool, origin: [0, 0, 1], direction: [0, 0, -1], pressure: 1,
});

describe('FluidPointers', () => {
  it('holds a tool from down to up', () => {
    const pointers = new FluidPointers();
    pointers.handle([sample('down')]);
    expect(pointers.of('pour')).not.toBeNull();
    expect(pointers.of('wipe')).toBeNull();
    pointers.handle([sample('up')]);
    expect(pointers.of('pour')).toBeNull();
  });

  it('ignores the moves of a pointer that it let go, and the tools of the fabric', () => {
    const pointers = new FluidPointers();
    pointers.handle([sample('down')]);
    pointers.clear();
    pointers.handle([sample('move'), sample('down', 'grab')]);
    expect([pointers.of('pour'), pointers.of('grab')]).toEqual([null, null]);
  });

  it('feels a held poke as a finger that goes no deeper than its limit, and nothing without one', () => {
    const pointers = new FluidPointers();
    const field = { data: new Float32Array(8).fill(1), dims: [2, 2, 2], origin: [-1, -1, -1], voxel: 2 } as unknown as DistanceField;
    expect(pointers.poke(field, 0.08, 1)).toBeNull();
    pointers.handle([sample('down', 'poke')]);
    const small = pointers.poke(field, 0.02, 1)!;
    const large = pointers.poke(field, 0.4, 1)!;
    expect([small.depth, large.depth, pointers.poke(field, 0.4, 0)!.depth]).toEqual([0.02, 0.08, 0]);
    expect(large.reach).toBeGreaterThan(1);
    pointers.handle([sample('up', 'poke')]);
    expect(pointers.poke(field, 0.08, 1)).toBeNull();
  });
});
