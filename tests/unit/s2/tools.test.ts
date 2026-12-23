import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../../../src/contracts/settings';
import type { PointerPhase, PointerSample, SimTool, Vec3 } from '../../../src/contracts/simulation';
import type { FabricHit } from '../../../src/sim/fabric/picking';
import { dragTarget, FabricTools, tent } from '../../../src/sim/fabric/tools';

const FORWARD: Vec3 = [0, 0, -1];
const SETTINGS = defaultSettings();

const sample = (phase: PointerPhase, tool: SimTool = 'grab', x = 0, pointerId = 1): PointerSample => ({
  pointerId, tool, phase, pressure: 1, origin: [x, 0, 2], direction: [0, 0, -1],
});

const hit: FabricHit = {
  distance: 1.5, position: [0, 0, 0.5], normal: [0, 0, 1], rest: [0, 0, 0.5], vertex: 7, vertexPosition: [0, 0, 0.5], grid: [0, 0],
};

/** Puts a pointer down and answers its picks with `found`. */
function press(tools: FabricTools, tool: SimTool, found: FabricHit | null = hit) {
  tools.handle([sample('down', tool)], FORWARD);
  for (const request of tools.takeRequests(8)) if (request.purpose !== 'hit') tools.answer(request, found);
}

describe('FabricTools', () => {
  it('pinches the picked vertex and drags it with the pointer', () => {
    const tools = new FabricTools();
    press(tools, 'grab');
    tools.handle([sample('move', 'grab', 0.3)], FORWARD);
    expect(tools.uniforms(SETTINGS)).toMatchObject([{ kind: 'grab', vertex: 7, centre: [0.3, 0, 0.5] }]);
    tools.handle([sample('up')], FORWARD);
    expect(tools.uniforms(SETTINGS)).toEqual([]);
  });

  it('holds nothing where the down missed the fabric', () => {
    const tools = new FabricTools();
    press(tools, 'grab', null);
    expect(tools.uniforms(SETTINGS)).toEqual([]);
  });

  it('drops the answer for a pointer that was let go before it arrived', () => {
    const tools = new FabricTools();
    tools.handle([sample('down')], FORWARD);
    const requests = tools.takeRequests(8);
    tools.handle([sample('up')], FORWARD);
    for (const request of requests) tools.answer(request, hit);
    expect(tools.uniforms(SETTINGS)).toEqual([]);
  });

  it('keeps the ray of a down while later moves replace the waiting hit request', () => {
    const tools = new FabricTools();
    tools.handle([sample('down')], FORWARD);
    tools.handle([sample('move', 'grab', 0.1)], FORWARD);
    tools.handle([sample('move', 'grab', 0.2)], FORWARD);
    const requests = tools.takeRequests(8);
    expect(requests.map((r) => [r.purpose, r.ray.origin[0]])).toEqual([['grab', 0], ['hit', 0.2]]);
  });

  it('pushes in front of the surface for a poke, and blows along the ray', () => {
    const tools = new FabricTools();
    press(tools, 'poke');
    tools.handle([sample('down', 'blow', 0, 2)], FORWARD);
    const [poke, blow] = tools.uniforms(SETTINGS);
    expect(poke).toMatchObject({ kind: 'poke', vector: [0, 0, -1] });
    expect(poke!.centre[2]).toBeGreaterThanOrEqual(0.5);
    expect(blow).toMatchObject({ kind: 'blow', centre: [0, 0, 2], vector: [0, 0, -1] });
    expect(blow!.strength).toBeGreaterThan(0);
  });

  it('lets everything go on clear', () => {
    const tools = new FabricTools();
    press(tools, 'blow');
    tools.clear();
    tools.handle([sample('move', 'blow')], FORWARD);
    expect(tools.uniforms(SETTINGS)).toEqual([]);
  });
});

describe('tent', () => {
  const picked = { point: [0, 0, 0.5] as Vec3, normal: [0, 0, 1] as Vec3 };
  const shape = (target: Vec3, radius = 0.08, stretch = 0.6) => tent(picked, target, radius, stretch);

  it('reaches farther for a longer pull and a larger tool, and less far on stretchy fabric', () => {
    const { reach } = shape([0, 0, 0.9]);
    expect(shape([0, 0, 1.3]).reach).toBeGreaterThan(reach);
    expect(shape([0, 0, 0.9], 0.2).reach).toBeGreaterThan(reach);
    expect(shape([0, 0, 0.9], 0.08, 1).reach).toBeLessThan(reach);
  });

  it('has a blunter tip for a larger tool, within bounds', () => {
    expect(shape([0, 0, 0.9], 0.2).tip).toBeGreaterThan(shape([0, 0, 0.9]).tip);
    expect(shape([0, 0, 0.9], 0.001).tip).toBe(0.012);
    expect(shape([0, 0, 0.9], 1).tip).toBe(0.16);
  });

  it('guides a pull outward or along the object, and not one into it', () => {
    expect(shape([0, 0, 0.9]).guide).toBe(1);
    expect(shape([0.4, 0, 0.5]).guide).toBe(1);
    expect(shape([0, 0, 0.1]).guide).toBe(0);
    const slight = shape([0.4, 0, 0.38]).guide;
    expect(slight).toBeGreaterThan(0);
    expect(slight).toBeLessThan(1);
    expect(shape([0, 0, 0.5]).guide).toBe(1);
  });
});

describe('FabricTools.freeFor', () => {
  it('is far in the past for fabric that nothing has held', () => {
    expect(new FabricTools().freeFor(0.1)).toBeGreaterThan(1000);
  });

  it('counts from the frame in which the fabric was let go', () => {
    const tools = new FabricTools();
    press(tools, 'grab');
    expect(tools.freeFor(0.1)).toBe(0);
    tools.handle([sample('up')], FORWARD);
    expect(tools.freeFor(0.1)).toBe(0);
    expect(tools.freeFor(0.1)).toBeCloseTo(0.1, 9);
    expect(tools.freeFor(0.1)).toBeCloseTo(0.2, 9);
  });

  it('is held by air, and not by a grab that missed', () => {
    const tools = new FabricTools();
    press(tools, 'blow');
    expect(tools.freeFor(0.1)).toBe(0);
    const missed = new FabricTools();
    press(missed, 'grab', null);
    expect(missed.freeFor(0.1)).toBeGreaterThan(1000);
  });
});

describe('dragTarget', () => {
  it('follows the pointer on the plane that faces the camera', () => {
    expect(dragTarget(sample('move', 'grab', 0.4), [0, 0, 0.5], FORWARD)).toEqual([0.4, 0, 0.5]);
  });

  it('stays at most 1.2 from the picked point', () => {
    expect(dragTarget(sample('move', 'grab', 5), [0, 0, 0.5], FORWARD)[0]).toBeCloseTo(1.2, 9);
  });

  it('stays at the point for a ray along the plane', () => {
    expect(dragTarget(sample('move'), [0, 0, 0.5], [1, 0, 0])).toEqual([0, 0, 0.5]);
  });
});
