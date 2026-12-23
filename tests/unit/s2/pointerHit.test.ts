import { describe, expect, it } from 'vitest';
import { HALF_EXTENT, voxelSize, type DistanceField } from '../../../src/geometry/distanceField';
import type { FabricHit, PickRay } from '../../../src/sim/fabric/picking';
import { pointerHit, raycastField } from '../../../src/sim/fabric/pointerHit';

/** The exact field of a ball of radius 0.5 at the origin. */
function ball(resolution = 48): DistanceField {
  const data = new Float32Array(resolution ** 3 * 4);
  const at = (i: number) => -HALF_EXTENT + (i + 0.5) * voxelSize(resolution);
  for (let v = 0; v < resolution ** 3; v++) {
    const p = [v % resolution, Math.floor(v / resolution) % resolution, Math.floor(v / resolution ** 2)].map(at);
    const length = Math.hypot(...p);
    data.set([p[0]! / length, p[1]! / length, p[2]! / length, length - 0.5], v * 4);
  }
  return { resolution, data };
}

const field = ball();
const toward: PickRay = { origin: [0, 0, 3], direction: [0, 0, -1], atRest: false };
const away: PickRay = { origin: [0, 0, 3], direction: [0, 0, 1], atRest: false };
const fabricAt = (distance: number): FabricHit => ({
  distance, position: [0, 0, 3 - distance], normal: [0, 0, 1], rest: [0, 0, 0], vertex: 0, vertexPosition: [0, 0, 0], grid: [0, 0],
});

describe('pointer hits', () => {
  it('finds the surface of the object', () => {
    expect(raycastField(field, toward.origin, toward.direction)).toBeCloseTo(2.5, 2);
    expect(raycastField(field, away.origin, away.direction)).toBeNull();
  });

  it('reports the fabric in front of the object, and the object in front of the fabric', () => {
    expect(pointerHit(1, toward, fabricAt(2.4), field).target).toBe('fabric');
    const object = pointerHit(1, toward, fabricAt(3.6), field);
    expect(object.target).toBe('object');
    expect(object.normal[2]).toBeCloseTo(1, 2);
  });

  it('reports nothing for a ray that leaves', () => {
    expect(pointerHit(1, away, null, field)).toMatchObject({ pointerId: 1, target: 'none' });
  });
});
