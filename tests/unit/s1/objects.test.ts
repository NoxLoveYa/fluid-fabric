import { describe, expect, it, vi } from 'vitest';
import { ObjectLoadError, UPLOAD_MAX_BYTES, type ObjectLoadErrorCode } from '../../../src/contracts/geometry';
import { buildObject } from '../../../src/geometry';
import { inspect } from '../../../src/geometry/mesh/mesh';
import { box, file, glb, openObj, watertightGlb } from './testFiles';
import { BUILT_IN, meshOf, OBJECTS } from './meshes';
import { UploadWorker } from './uploadWorker';

vi.stubGlobal('Worker', UploadWorker);

describe.each(OBJECTS)('%s', (name) => {
  it('stays inside radius 1 and has no degenerate triangles', async () => {
    const { positions, normals, indices } = await meshOf(name);
    let farthest = 0;
    for (let i = 0; i < positions.length; i += 3) {
      farthest = Math.max(farthest, Math.hypot(positions[i]!, positions[i + 1]!, positions[i + 2]!));
      expect(Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!)).toBeCloseTo(1, 4);
    }
    expect(farthest).toBeLessThanOrEqual(1);
    expect(farthest).toBeGreaterThan(0.75);
    let smallest = Infinity;
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => Array.from(positions.subarray(indices[t + k]! * 3, indices[t + k]! * 3 + 3)));
      const [e, f] = [b!.map((v, k) => v - a![k]!), c!.map((v, k) => v - a![k]!)];
      smallest = Math.min(smallest, Math.hypot(e[1]! * f[2]! - e[2]! * f[1]!, e[2]! * f[0]! - e[0]! * f[2]!, e[0]! * f[1]! - e[1]! * f[0]!) / 2);
    }
    expect(smallest).toBeGreaterThan(1e-9);
  });
});

describe('built-in objects', () => {
  it.each(BUILT_IN)('%s is closed, with its triangles facing outward', async (name) => {
    const { closed, volume } = inspect(await meshOf(name));
    expect(closed).toBe(true);
    expect(volume).toBeGreaterThan(0.05);
  });
});

describe('uploads', () => {
  it('centres and scales a model and applies the placement of its nodes', async () => {
    const { positions, topology } = await meshOf('glb');
    // The box is 2 high and the torus 1.8 wide, so the column stands upright.
    expect(topology).toEqual({ kind: 'sleeve', axis: 'y' });
    for (let axis = 0; axis < 3; axis++) {
      const values = positions.filter((_, i) => i % 3 === axis);
      expect(Math.min(...values) + Math.max(...values)).toBeCloseTo(0, 5);
    }
  });

  it('lays the sleeve along the longest side', async () => {
    const long = await buildObject({ kind: 'upload', file: file('long.GLB', glb([box(1, 0.2, 0.2)])) });
    expect(long.topology).toEqual({ kind: 'sleeve', axis: 'x' });
  });

  it('turns an inside-out model, and a mirrored one, right side out', async () => {
    const inside = box(1, 1, 1);
    const reversed = { ...inside, indices: [...inside.indices].reverse() };
    for (const mesh of [reversed, { ...box(1, 1, 1), scale: [-1, 1, 1] as const }]) {
      const result = await buildObject({ kind: 'upload', file: file('box.glb', glb([mesh])) });
      expect(inspect(result).volume).toBeGreaterThan(0);
    }
  });

  it('keeps hard edges hard', async () => {
    const { positions, normals } = await buildObject({ kind: 'upload', file: file('box.glb', glb([box(1, 1, 1)])) });
    expect(positions).toHaveLength(24 * 3);
    expect(Math.max(...normals)).toBeCloseTo(1, 5);
  });

  it('ignores materials and textures of the file', async () => {
    const extra = { materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }], textures: [{ source: 0 }], images: [{ uri: 'http://example.invalid/a.png' }] };
    const result = await buildObject({ kind: 'upload', file: file('box.glb', glb([box(1, 1, 1)], extra)) });
    expect(result.indices).toHaveLength(36);
  });

  /** 1000 triangles, placed by more nodes than the read limit allows. */
  const manyTriangles = () => glb([{ positions: box(1, 1, 1).positions, indices: Array.from({ length: 3000 }, (_, i) => i % 3) }], {
    nodes: Array.from({ length: 3001 }, () => ({ mesh: 0 })), scenes: [{ nodes: Array.from({ length: 3001 }, (_, i) => i) }],
  });
  const bad: [ObjectLoadErrorCode, string, () => File][] = [
    ['unsupported-format', 'another extension', () => file('model.3ds', 'solid x')],
    ['too-large', 'over the byte limit', () => Object.defineProperty(file('a.obj', ''), 'size', { value: UPLOAD_MAX_BYTES + 1 }) as File],
    ['too-many-triangles', 'over the triangle limit', () => file('a.glb', manyTriangles())],
    ['empty', 'no faces', () => file('a.obj', 'v 0 0 0\nv 1 0 0\n')],
    ['empty', 'only degenerate faces', () => file('a.obj', 'v 0 0 0\nv 1 0 0\nv 2 0 0\nf 1 2 3\n')],
    ['empty', 'a scene without meshes', () => file('a.glb', glb([]))],
    ['parse-failed', 'not a GLB', () => file('a.glb', 'this is text')],
    ['parse-failed', 'cut off', () => file('a.glb', watertightGlb().slice(0, 700))],
    ['parse-failed', 'needs another file', () => file('a.glb', glb([box(1, 1, 1)], { buffers: [{ byteLength: 4, uri: 'http://example.invalid/a.bin' }] }))],
    ['parse-failed', 'binary OBJ', () => file('a.obj', new Uint8Array([0, 1, 2, 3]))],
    ['parse-failed', 'missing vertex', () => file('a.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n')],
  ];

  it.each(bad)('rejects with %s: %s', async (code, _, make) => {
    const error = await buildObject({ kind: 'upload', file: make() }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ObjectLoadError);
    expect((error as ObjectLoadError).code).toBe(code);
  });

  it('accepts the open test model', async () => {
    const result = await buildObject({ kind: 'upload', file: file('bowl.obj', openObj()) });
    expect(inspect(result).closed).toBe(false);
  });
});
