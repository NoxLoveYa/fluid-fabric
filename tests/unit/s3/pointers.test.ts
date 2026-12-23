import { describe, expect, it } from 'vitest';
import type { PointerPhase, PointerSample, SimTool } from '../../../src/contracts/simulation';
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
});
