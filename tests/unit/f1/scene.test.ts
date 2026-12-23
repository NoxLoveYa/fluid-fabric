import { describe, expect, it } from 'vitest';
import type { ObjectMeshData } from '../../../src/contracts/geometry';
import { SETTINGS_SCHEMA } from '../../../src/contracts/settings';
import { bakeOcclusion, hiddenAt, lossFor, mergeTriangles } from '../../../src/render/scene/occlusion';
import { directionOf, RIGS } from '../../../src/render/scene/rigs';

/** A ball around the origin, with triangles that face outward. */
function ball(radius: number, rings = 40, sectors = 80): ObjectMeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= rings; i++) {
    for (let j = 0; j <= sectors; j++) {
      const [a, b] = [(i / rings) * Math.PI, (j / sectors) * 2 * Math.PI];
      positions.push(radius * Math.sin(a) * Math.cos(b), radius * Math.cos(a), radius * Math.sin(a) * Math.sin(b));
      if (i === rings || j === sectors) continue;
      const [p, q] = [i * (sectors + 1) + j, (i + 1) * (sectors + 1) + j];
      indices.push(p, p + 1, q, q, p + 1, q + 1);
    }
  }
  return {
    positions: new Float32Array(positions), normals: new Float32Array(positions.map((value) => value / radius)),
    indices: new Uint32Array(indices), topology: { kind: 'sleeve', axis: 'y' },
  };
}

const lossAt = (object: ObjectMeshData, point: [number, number, number], normal: [number, number, number]) => {
  const hidden = new Float32Array(4);
  hiddenAt(mergeTriangles(object), ...point, hidden);
  return lossFor(hidden, ...normal);
};

describe('occlusion', () => {
  it('matches the light that a ball hides', () => {
    const object = ball(0.5);
    // The hidden share of the sphere, and the mean direction of a cap with the half angle a.
    const a = Math.asin(0.5);
    const expected = (1 - Math.cos(a)) / 2 + Math.sin(a) ** 2 / 2;
    const share = lossAt(object, [0, -1, 0], [0, 1, 0]) / expected;
    expect(share).toBeGreaterThan(0.9);
    expect(share).toBeLessThan(1.1);
    expect(lossAt(object, [0, -1, 0], [0, -1, 0])).toBe(0);
    expect(lossAt(object, [0, -3, 0], [0, 1, 0])).toBeLessThan(0.04);
  });

  it('merges triangles without losing area', () => {
    const { clusters, patches } = mergeTriangles(ball(0.5));
    expect(clusters.length).toBeLessThan(patches.length / 4);
    let area = 0;
    for (let i = 6; i < patches.length; i += 7) area += patches[i]!;
    // Patches are flat, so they are a little smaller than the ball.
    expect(area / (4 * Math.PI * 0.25)).toBeGreaterThan(0.95);
    expect(area / (4 * Math.PI * 0.25)).toBeLessThan(1);
  });

  it('puts the floor just under the object, darkest at the contact', () => {
    const { floor, floorY, bounds, dispose } = bakeOcclusion(ball(0.5));
    expect(bounds.bottom).toBeCloseTo(-0.5, 5);
    expect(bounds.top).toBeCloseTo(0.5, 5);
    expect(floorY).toBeLessThan(-0.5);
    const { data, width } = floor.image as { data: Uint16Array; width: number };
    const middle = data[(width / 2) * width + width / 2]!;
    // Half floats of one sign sort like whole numbers. 0x3800 is 0.5.
    expect(middle).toBeGreaterThan(0x3800);
    expect(middle / Math.max(...data)).toBeGreaterThan(0.99);
    expect(data[0]!).toBeLessThan(middle);
    dispose();
  });
});

describe('environments', () => {
  it('has a rig for every choice, and its directions follow the convention', () => {
    const choice = SETTINGS_SCHEMA['light.environment'] as { readonly options: readonly string[] };
    expect(Object.keys(RIGS).sort()).toEqual([...choice.options].sort());
    const close = (found: readonly number[], expected: number[]) => found.forEach((value, k) => expect(value).toBeCloseTo(expected[k]!, 6));
    close(directionOf(0, 0), [0, 0, 1]);
    close(directionOf(90, 0), [1, 0, 0]);
    close(directionOf(0, 90), [0, 1, 0]);
  });
});
