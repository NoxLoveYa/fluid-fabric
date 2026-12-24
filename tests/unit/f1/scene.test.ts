import { BoxGeometry, DataUtils, PMREMGenerator } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import type { ObjectMeshData } from '../../../src/contracts/geometry';
import { SETTINGS_SCHEMA } from '../../../src/contracts/settings';
import { buildObject } from '../../../src/geometry';
import { createEnvironment } from '../../../src/render/scene/environment';
import { bakeOcclusion, hiddenAt, lossFor, mergeTriangles, MOST_CUTS, refine, VOLUME_EXTENT } from '../../../src/render/scene/occlusion';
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

/** A cube of side 1.1, with this many squares along each edge. */
function box(parts: number): ObjectMeshData {
  const made = new BoxGeometry(1.1, 1.1, 1.1, parts, parts, parts);
  return {
    positions: made.getAttribute('position').array as Float32Array, normals: made.getAttribute('normal').array as Float32Array,
    indices: new Uint32Array(made.index!.array), topology: { kind: 'sleeve', axis: 'y' },
  };
}

/** Sum of the triangle areas along z, which counts a triangle that was turned over as negative. */
function areaAlongZ({ positions, indices }: ObjectMeshData): number {
  let sum = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
    sum += ((positions[b]! - positions[a]!) * (positions[c + 1]! - positions[a + 1]!)
      - (positions[b + 1]! - positions[a + 1]!) * (positions[c]! - positions[a]!)) / 2;
  }
  return sum;
}

describe('occlusion of large triangles', () => {
  it('is the same for a cube of 12 triangles as for a finely divided one', () => {
    const [coarse, fine] = [1, 40].map((parts) => {
      const { distance, floor, dispose } = bakeOcclusion(box(parts));
      const { data, width } = distance.image as { data: Uint16Array; width: number };
      const at = (value: number) => Math.floor(((value + VOLUME_EXTENT) / (2 * VOLUME_EXTENT)) * width);
      const above = DataUtils.fromHalfFloat(data[(at(0) * width + at(0.56)) * width + at(0)]!);
      const map = floor.image as { data: Uint16Array; width: number };
      const below = DataUtils.fromHalfFloat(map.data[(map.width / 2) * map.width + map.width / 2]!);
      dispose();
      return { above, below };
    });
    const voxel = (2 * VOLUME_EXTENT) / 64;
    expect(Math.abs(coarse!.above - fine!.above)).toBeLessThan(voxel / 2);
    expect(coarse!.above).toBeLessThan(voxel);
    expect(coarse!.below).toBeGreaterThan(0.5);
    expect(Math.abs(coarse!.below / fine!.below - 1)).toBeLessThan(0.1);
  });

  it('cuts without a gap or a turned triangle, and stops at the cap', () => {
    // A thousand triangles of the size of the object, which in small pieces would be many millions.
    const corners = [-0.6, -0.5, 0, 0.6, -0.5, 0, 0, 0.6, 0];
    const many: ObjectMeshData = {
      positions: new Float32Array(Array.from({ length: 1000 }, (_, i) => corners.map((value, k) => (k % 3 === 2 ? i * 1e-4 : value))).flat()),
      normals: new Float32Array(Array.from({ length: 3000 }, () => [0, 0, 1]).flat()),
      indices: Uint32Array.from({ length: 3000 }, (_, i) => i), topology: { kind: 'sleeve', axis: 'y' },
    };
    const cut = refine(many);
    expect(cut.indices.length / 3).toBe(1000 + MOST_CUTS);
    expect(areaAlongZ(cut)).toBeCloseTo(areaAlongZ(many), 1);
    for (let t = 0; t < 30; t += 3) expect(areaAlongZ({ ...cut, indices: cut.indices.slice(-30 + t, -27 + t || undefined) })).toBeGreaterThan(0);
  });

  it('leaves the built-in objects as they are', async () => {
    for (const kind of ['knot', 'sphere', 'vase', 'balloonDog', 'statue', 'star'] as const) {
      const object = await buildObject({ kind });
      expect(refine(object), kind).toBe(object);
    }
  });
});

describe('environments', () => {
  it('draws an environment only when it is another one', () => {
    const drawn = vi.spyOn(PMREMGenerator.prototype, 'fromScene').mockReturnValue({ texture: {} } as never);
    const environment = createEnvironment({} as never, 'studio', 16);
    // What opening the stage does: it applies every setting, also the one that it began with.
    environment.show('studio');
    expect(drawn).toHaveBeenCalledTimes(1);
    environment.show('neon');
    environment.show('neon');
    environment.show('studio');
    expect(drawn).toHaveBeenCalledTimes(3);
    drawn.mockRestore();
  });

  it('has a rig for every choice, and its directions follow the convention', () => {
    const choice = SETTINGS_SCHEMA['light.environment'] as { readonly options: readonly string[] };
    expect(Object.keys(RIGS).sort()).toEqual([...choice.options].sort());
    const close = (found: readonly number[], expected: number[]) => found.forEach((value, k) => expect(value).toBeCloseTo(expected[k]!, 6));
    close(directionOf(0, 0), [0, 0, 1]);
    close(directionOf(90, 0), [1, 0, 0]);
    close(directionOf(0, 90), [0, 1, 0]);
  });
});
