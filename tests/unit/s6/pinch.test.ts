import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../../../src/contracts/settings';
import type { PointerPhase, PointerSample, Vec3 } from '../../../src/contracts/simulation';
import { FabricTools } from '../../../src/sim/fabric/tools';

const FORWARD: Vec3 = [0, 0, -1];

const sample = (phase: PointerPhase, x: number): PointerSample =>
  ({ pointerId: 1, tool: 'grab', phase, pressure: 1, origin: [x, 0, 2], direction: FORWARD });

describe('the pinch of a grab', () => {
  it('follows by an even share each substep, at a top speed, whatever the frames', () => {
    const settings = defaultSettings();
    const tools = new FabricTools();
    tools.handle([sample('down', 0)], FORWARD);
    const hit = { distance: 1.5, position: [0, 0, 0.5], normal: [0, 0, 1], rest: [0, 0, 0.5], vertex: 7, vertexPosition: [0, 0, 0.5], grid: [0, 0] } as const;
    for (const request of tools.takeRequests(8)) if (request.purpose === 'grab') tools.answer(request, hit);
    tools.handle([sample('move', 0.6)], FORWARD);
    // A tenth of a second at 3 units per second, in 24 substeps.
    const [first] = tools.uniforms(settings, 0.1, 24);
    expect(first!.centre[0]).toBeCloseTo(0.3, 9);
    expect(first!.vector[0]).toBeCloseTo(0.3 / 24, 9);
    // A frame without ticks moves nothing.
    expect(tools.uniforms(settings, 0, 0)[0]!.centre[0]).toBeCloseTo(0.3, 9);
    expect(tools.uniforms(settings, 1, 24)[0]!.centre[0]).toBeCloseTo(0.6, 9);
    // Without a time, the answer is where the pointer is, and nothing moves on.
    expect(tools.uniforms(settings)[0]!.centre[0]).toBeCloseTo(0.6, 9);
  });
});