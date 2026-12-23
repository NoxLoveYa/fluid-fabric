import { describe, expect, it } from 'vitest';
import type { PointerSample, Vec3 } from '../../../src/contracts/simulation';
import { HALF_EXTENT, voxelSize, type DistanceField } from '../../../src/geometry/distanceField';
import { arcTo, placeAt, velocityAt } from '../../../src/sim/fluid/arc';
import { findNozzle, NO_ARC, PourAim, type Found, type Pour } from '../../../src/sim/fluid/nozzle';

const RADIUS = 0.3;

/** The exact field of balls of radius 0.3 at the given centres, with the gradient that the normal comes from. */
function balls(...centres: Vec3[]): DistanceField {
  const resolution = 48;
  const data = new Float32Array(resolution ** 3 * 4);
  const at = (i: number) => -HALF_EXTENT + (i + 0.5) * voxelSize(resolution);
  for (let v = 0; v < resolution ** 3; v++) {
    const p = [v % resolution, Math.floor(v / resolution) % resolution, Math.floor(v / resolution ** 2)].map(at);
    const away = centres.map((c) => p.map((x, k) => x - c[k]!));
    const distances = away.map((d) => Math.hypot(...d));
    const nearest = distances.indexOf(Math.min(...distances));
    data.set([...away[nearest]!.map((x) => x / distances[nearest]!), distances[nearest]! - RADIUS], v * 4);
  }
  return { resolution, data };
}

const POUR: Pour = { down: [0, -1, 0], gravity: 9.8, height: 0.45, speed: 1.2, radius: 0.02 };
const ray = (x: number, y: number): PointerSample => ({
  pointerId: 1, phase: 'down', tool: 'pour', origin: [x, y, 4], direction: [0, 0, -1], pressure: 1,
});

/** How close the flight from a nozzle passes to a point. */
function passes({ position, direction, speed }: Found, point: Vec3, pour = POUR): number {
  const arc = {
    start: position, velocity: direction.map((d) => d * speed) as unknown as Vec3,
    gravity: pour.down.map((d) => d * pour.gravity) as unknown as Vec3, seconds: 0,
  };
  let closest = Infinity;
  for (let t = 0; t < 1; t += 0.001) closest = Math.min(closest, Math.hypot(...placeAt(arc, t).map((p, k) => p - point[k]!)));
  return closest;
}

/** The point of the ball at the origin that the ray of `ray(x, y)` meets. */
const onBall = (x: number, y: number): Vec3 => [x, y, Math.sqrt(RADIUS * RADIUS - x * x - y * y)];

describe('arcTo', () => {
  it('ends on the target, coming down, from any angle', () => {
    for (const angle of [0, 0.5, 1.5, 1.8]) {
      const arc = arcTo([0.1, 0.2, 0.3], [0, -1, 0], 9.8, [0, 0, 1], 0.4, 1.2, angle)!;
      placeAt(arc, arc.seconds).forEach((p, k) => expect(p).toBeCloseTo([0.1, 0.2, 0.3][k]!, 6));
      expect(arc.start[1]).toBeCloseTo(0.6, 6);
      expect(velocityAt(arc, arc.seconds)[1]).toBeLessThan(0);
    }
  });

  it('knows that an upward throw without gravity never comes down', () => {
    expect(arcTo([0, 0, 0], [0, -1, 0], 0, [0, 0, 1], 0.4, 1.2, 2)).toBeNull();
    expect(arcTo([0, 0, 0], [0, -1, 0], 0, [0, 0, 1], 0.4, 1.2, 0.5)).not.toBeNull();
  });
});

describe('findNozzle beside the object', () => {
  it('pours from the place on the ray that falls the wanted height onto the object', () => {
    // The ray passes over the ball without meeting it.
    const { position, direction, arc } = findNozzle(balls([0, 0, 0]), ray(0, 0.75), POUR);
    expect(direction).toEqual(POUR.down);
    expect(position[1]).toBe(0.75);
    expect(Math.abs(position[2])).toBeLessThan(0.1);
    expect(arc).toBeNull();
  });

  it('takes the nearer of two places that fall about far enough', () => {
    const field = balls([0, 0, 0.6], [0, 0, -0.6]);
    expect(findNozzle(field, ray(0, 0.75), POUR).position[2]).toBeGreaterThan(0.4);
  });

  it('pours nearest to the middle of the scene where nothing is below', () => {
    expect(findNozzle(balls([0, 0, 0]), ray(1.2, 0.5), POUR).position).toEqual([1.2, 0.5, 0]);
  });
});

describe('findNozzle on the object', () => {
  it('lets the stream fall straight from the pour height onto an open place', () => {
    const target = onBall(0, 0.2);
    const found = findNozzle(balls([0, 0, 0]), ray(0, 0.2), POUR);
    expect(found.direction).toEqual([0, -1, 0]);
    expect(found.position[1]).toBeCloseTo(target[1] + 0.45, 1);
    expect(passes(found, target)).toBeLessThan(0.03);
  });

  it('comes from the side of the camera onto a place that a straight fall would miss', () => {
    const target = onBall(0, -0.05);
    const found = findNozzle(balls([0, 0, 0]), ray(0, -0.05), POUR);
    expect(found.position[2]).toBeGreaterThan(target[2] + 0.1);
    expect(found.direction[2]).toBeLessThan(0);
    expect(passes(found, target)).toBeLessThan(0.03);
  });

  it('goes around what hangs over the place', () => {
    const field = balls([0, -0.4, 0], [0, 0.4, 0]);
    const target: Vec3 = [0, -0.4 + 0.25, Math.sqrt(RADIUS ** 2 - 0.25 ** 2)];
    const found = findNozzle(field, ray(0, target[1]), POUR);
    expect(found.arc!.index).not.toBe(NO_ARC);
    expect(found.position[2]).toBeGreaterThan(RADIUS);
    expect(passes(found, target)).toBeLessThan(0.03);
  });

  it('aims along the ray from just in front of a place that no fall reaches', () => {
    const { position, direction, arc } = findNozzle(balls([0, 0, 0]), ray(0, -0.27), POUR);
    expect(arc!.index).toBe(NO_ARC);
    expect(direction[2]).toBeLessThan(-0.99);
    expect(position[2]).toBeCloseTo(onBall(0, -0.27)[2] + 0.05, 1);
  });

  it('falls along a tilted gravity', () => {
    const pour: Pour = { ...POUR, down: [0.6, -0.8, 0] };
    const target = onBall(-0.15, 0.15);
    const found = findNozzle(balls([0, 0, 0]), ray(-0.15, 0.15), pour);
    expect(found.position[0]).toBeLessThan(target[0] - 0.15);
    expect(found.position[1]).toBeGreaterThan(target[1] + 0.2);
    expect(passes(found, target, pour)).toBeLessThan(0.03);
  });
});

describe('PourAim', () => {
  const field = balls([0, 0, 0]);
  const offset = (position: Vec3, x: number, y: number) => position.map((p, k) => p - onBall(x, y)[k]!);

  it('glides from one arc to another, and keeps landing on the pointed place', () => {
    const aim = new PourAim();
    let before = offset(aim.follow(field, ray(0, 0.2), POUR, 1 / 60).position, 0, 0.2);
    let largest = 0;
    let total = 0;
    for (let frame = 0; frame < 60; frame++) {
      const y = 0.2 - frame * 0.005;
      const place = aim.follow(field, ray(0, y), POUR, 1 / 60);
      const now = offset(place.position, 0, y);
      const moved = Math.hypot(...now.map((v, k) => v - before[k]!));
      largest = Math.max(largest, moved);
      total += moved;
      before = now;
      expect(passes({ ...place, anchor: [0, 0, 0], onObject: true, arc: null }, onBall(0, y)), `frame ${frame}`).toBeLessThan(0.04);
    }
    expect(total, 'the nozzle did go from above to the front').toBeGreaterThan(0.1);
    expect(largest, 'no jump').toBeLessThan(0.05);
  });

  it('moves with the pointed place without lagging behind', () => {
    const aim = new PourAim();
    aim.follow(field, ray(0, 0.25), POUR, 1 / 60);
    const moved = aim.follow(field, ray(0.02, 0.25), POUR, 1 / 60);
    expect(moved.position[0]).toBeCloseTo(0.02, 2);
  });

  it('answers a held pointer the same every frame', () => {
    const aim = new PourAim();
    const first = aim.follow(field, ray(0, 0.2), POUR, 1 / 60);
    expect(aim.follow(field, ray(0, 0.2), POUR, 1 / 60)).toEqual(first);
  });
});
