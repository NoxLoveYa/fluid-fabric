import { describe, expect, it } from 'vitest';
import type { PointerSample, Vec3 } from '../../../src/contracts/simulation';
import { HALF_EXTENT, voxelSize, type DistanceField } from '../../../src/geometry/distanceField';
import { findNozzle } from '../../../src/sim/fluid/nozzle';

/** The exact field of balls of radius 0.3 at the given centres. */
function balls(...centres: Vec3[]): DistanceField {
  const resolution = 48;
  const data = new Float32Array(resolution ** 3 * 4);
  const at = (i: number) => -HALF_EXTENT + (i + 0.5) * voxelSize(resolution);
  for (let v = 0; v < resolution ** 3; v++) {
    const p = [v % resolution, Math.floor(v / resolution) % resolution, Math.floor(v / resolution ** 2)].map(at);
    data[v * 4 + 3] = Math.min(...centres.map((c) => Math.hypot(p[0]! - c[0], p[1]! - c[1], p[2]! - c[2]) - 0.3));
  }
  return { resolution, data };
}

const DOWN: Vec3 = [0, -1, 0];
const ray = (x: number, y: number): PointerSample => ({
  pointerId: 1, phase: 'down', tool: 'pour', origin: [x, y, 4], direction: [0, 0, -1], pressure: 1,
});

describe('findNozzle', () => {
  it('pours from the place on the ray that falls the wanted height onto the object', () => {
    const { position, direction } = findNozzle(balls([0, 0, 0]), ray(0, 0.75), DOWN, 0.45);
    expect(direction).toEqual(DOWN);
    expect(position[1]).toBe(0.75);
    expect(Math.abs(position[2])).toBeLessThan(0.1);
  });

  it('takes the nearer of two places that fall about far enough', () => {
    const field = balls([0, 0, 0.6], [0, 0, -0.6]);
    expect(findNozzle(field, ray(0, 0.75), DOWN, 0.45).position[2]).toBeGreaterThan(0.4);
  });

  it('aims along the ray from just in front of a pointed object', () => {
    const { position, direction } = findNozzle(balls([0, 0, 0]), ray(0, 0), DOWN, 0.45);
    expect(direction).toEqual([0, 0, -1]);
    expect(position[2]).toBeCloseTo(0.35, 1);
  });

  it('pours nearest to the middle of the scene where nothing is below', () => {
    expect(findNozzle(balls([0, 0, 0]), ray(1.2, 0.5), DOWN, 0.45).position).toEqual([1.2, 0.5, 0]);
  });
});
