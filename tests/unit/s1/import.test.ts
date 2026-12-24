// Every format that the app imports, and what it does with files that are wrong, large or lie about their size.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { BoxGeometry, Mesh } from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYExporter } from 'three/addons/exporters/PLYExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ObjectLoadError, UPLOAD_MAX_TRIANGLES, type ObjectLoadErrorCode, type ObjectMeshData } from '../../../src/contracts/geometry';
import { bounds, inspect } from '../../../src/geometry/mesh/mesh';
import { simplify } from '../../../src/geometry/upload/simplify';
import { buildUpload } from '../../../src/geometry/upload/upload';
import { corners, emptyRecordFirst, fbx, gltf, griddedBox, packedFbx, prismPly, stl } from './importFiles';
import { box, file, glb } from './testFiles';

const requests: string[] = [];
// Node has no server: the two files of the Draco decoder come from the package, data: addresses are in the file itself,
// and anything else is a failure. In Node the decoder asks for `require` and `__dirname`, and three for `ProgressEvent`.
beforeAll(() => {
  const real = fetch;
  vi.stubGlobal('require', createRequire(import.meta.url));
  vi.stubGlobal('__dirname', '.');
  vi.stubGlobal('ProgressEvent', class extends Event {});
  vi.stubGlobal('fetch', async (input: string | Request) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('data:')) return real(input);
    const name = /draco_(decoder\.wasm|wasm_wrapper\.js)/.exec(url)?.[0];
    if (!name) {
      requests.push(url);
      throw new Error('no request is allowed');
    }
    return new Response(readFileSync(new URL(`../../../node_modules/three/examples/jsm/libs/draco/gltf/${name}`, import.meta.url)));
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  expect(requests).toEqual([]);
});

const fixture = (name: string) => file(name, readFileSync(new URL(`../../fixtures/import/${name}`, import.meta.url)));
const upload = (name: string, content: BlobPart) => buildUpload(file(name, content));

async function refused(promise: Promise<unknown>): Promise<ObjectLoadErrorCode | string> {
  const error = await promise.then(() => 'loaded', (thrown: unknown) => thrown);
  return error instanceof ObjectLoadError ? error.code : String(error);
}

const extent = ({ positions }: ObjectMeshData) => {
  const { low, high } = bounds(positions);
  return high.map((value, k) => value - low[k]!);
};

/** The size of the box around a mesh and the middle of its surface: the same for one model in any triangle order. */
function shape(mesh: ObjectMeshData): number[] {
  const { positions, indices } = mesh;
  let area = 0;
  const middle = [0, 0, 0];
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => Array.from(positions.subarray(indices[t + k]! * 3, indices[t + k]! * 3 + 3)));
    const [e, f] = [b!.map((v, k) => v - a![k]!), c!.map((v, k) => v - a![k]!)];
    const weight = Math.hypot(e[1]! * f[2]! - e[2]! * f[1]!, e[2]! * f[0]! - e[0]! * f[2]!, e[0]! * f[1]! - e[1]! * f[0]!);
    area += weight;
    for (let k = 0; k < 3; k++) middle[k]! += (weight * (a![k]! + b![k]! + c![k]!)) / 3;
  }
  return [...extent(mesh), ...middle.map((value) => value / area)];
}

const expectClose = (actual: readonly number[], wanted: readonly number[], digits = 2) =>
  actual.forEach((value, i) => expect(value, `value ${i} of ${actual}`).toBeCloseTo(wanted[i]!, digits));

/** A box that is 1 wide, 2 deep and 3 high, where Z is up. */
const zUpBox = box(0.5, 1, 1.5);

describe('one model in every format', () => {
  it.each(['model-draco.glb', 'model-meshopt.glb', 'model.fbx', 'model.obj', 'model.stl', 'model.ply'])(
    '%s reads the same shape, the same way up, as the GLB file', async (name) => {
      const [wanted, actual] = [await buildUpload(fixture('model.glb')), await buildUpload(fixture(name))];
      expectClose(shape(actual), shape(wanted));
      expect(inspect(actual)).toMatchObject({ closed: true });
      expect(actual.indices.length).toBe(wanted.indices.length);
    },
  );

  it('reads a .gltf file that holds its data', async () => {
    const binary = glb([box(1, 2, 0.5)]);
    expectClose(shape(await upload('a.gltf', gltf(binary))), shape(await upload('a.glb', binary)));
  });

  it('says to use GLB for a .gltf file that needs a .bin file', async () => {
    const error = await upload('a.gltf', gltf(glb([box(1, 1, 1)]), 'box.bin')).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'parse-failed', message: expect.stringContaining('one GLB file') });
  });

  it('places nodes inside nodes, mirrored ones too', async () => {
    const half = Math.SQRT1_2;
    const nodes = [
      { children: [1], rotation: [0, 0, half, half] }, // a quarter turn around z
      { mesh: 0, scale: [-3, 1, 1], translation: [5, 0, 0] },
    ];
    const mesh = await upload('a.glb', glb([box(1, 1, 1)], { nodes, scenes: [{ nodes: [0] }] }));
    const [x, y, z] = extent(mesh);
    expect(y! / x!).toBeCloseTo(3, 4);
    expect(z! / x!).toBeCloseTo(1, 4);
    expect(inspect(mesh).volume).toBeGreaterThan(0);
  });

  it.each([
    ['binary STL', 'a.stl', () => stl(corners(zUpBox))],
    ['text STL', 'a.stl', () => new STLExporter().parse(new Mesh(new BoxGeometry(1, 2, 3)))],
    ['text PLY', 'a.ply', () => new PLYExporter().parse(new Mesh(new BoxGeometry(1, 2, 3)), undefined as never) as string],
    ['binary PLY', 'a.ply', () => new PLYExporter().parse(new Mesh(new BoxGeometry(1, 2, 3)), undefined as never, { binary: true }) as ArrayBuffer],
    ['FBX with Z up', 'a.fbx', () => fbx(zUpBox, { zUp: true })],
  ])('turns Z up in a %s file', async (_, name, make) => {
    const mesh = await upload(name, make());
    const [x, y, z] = extent(mesh);
    expectClose([y! / x!, z! / x!], [3, 2], 4);
    expect(inspect(mesh)).toMatchObject({ closed: true });
    expect(inspect(mesh).volume).toBeGreaterThan(0);
  });

  it('keeps a mirrored FBX mesh right side out, and loads none of its textures', async () => {
    const mesh = await upload('a.fbx', fbx(box(1, 2, 3), { scale: [-1, 1, 1] }));
    expect(inspect(mesh).volume).toBeGreaterThan(0);
    expect(extent(mesh)[2]! / extent(mesh)[0]!).toBeCloseTo(3, 4);
  });

  it('ignores the material library of an OBJ file', async () => {
    const mesh = await upload('a.obj', 'mtllib http://example.invalid/a.mtl\nusemtl paint\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    expect(mesh.indices).toHaveLength(3);
  });
});

interface Packed {
  readonly data: Float32Array | Int16Array | Uint16Array | Uint8Array;
  readonly type: 'SCALAR' | 'VEC3' | 'VEC4';
  /** Elements in the data, which may hold more numbers than they need, for alignment. */
  readonly count: number;
  readonly stride?: number;
  readonly normalized?: boolean;
}

/** A .gltf file that holds these arrays, with one accessor for each, in the order given. */
function packed(arrays: readonly Packed[], json: Record<string, unknown>): string {
  const types = new Map<unknown, number>([[Float32Array, 5126], [Int16Array, 5122], [Uint16Array, 5123], [Uint8Array, 5121]]);
  return JSON.stringify({
    asset: { version: '2.0' }, scene: 0,
    buffers: arrays.map(({ data }) => ({ byteLength: data.byteLength, uri: `data:;base64,${Buffer.from(data.buffer).toString('base64')}` })),
    bufferViews: arrays.map(({ data, stride }, buffer) => ({ buffer, byteLength: data.byteLength, byteStride: stride })),
    accessors: arrays.map(({ data, type, count, normalized }, bufferView) => (
      { bufferView, componentType: types.get(data.constructor), type, count, normalized })),
    ...json,
  });
}

/** The GLB fixture with a change to its JSON. */
function changed(name: string, change: (json: any) => void): ArrayBuffer {
  const data = readFileSync(new URL(`../../fixtures/import/${name}`, import.meta.url));
  const length = data.readUInt32LE(12);
  const json = JSON.parse(data.subarray(20, 20 + length).toString());
  change(json);
  const text = Buffer.from(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4));
  const result = Buffer.concat([data.subarray(0, 20), text, data.subarray(20 + length)]);
  result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(text.length, 12);
  return Uint8Array.from(result).buffer;
}

const triangle = 'v 0 0 0\nv 1 0 0\nv 0 1 0\n';
const ply = (faces: string | number, body = '0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n', vertices = 3) =>
  `ply\nformat ascii 1.0\nelement vertex ${vertices}\nproperty float x\nproperty float y\nproperty float z\n`
  + `element face ${faces}\nproperty list uchar int vertex_indices\nend_header\n${body}`;
const cut = (name: string, share: number) => fixture(name).slice(0, Math.floor(fixture(name).size * share));

/** A .gltf file without data: `count` nodes that show one mesh of `parts` parts. */
const manyParts = (count: number, parts: number, extra: Record<string, unknown> = {}, node: object = { mesh: 0 }) => JSON.stringify({
  asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: Array.from({ length: count }, (_, i) => i) }],
  accessors: [{ componentType: 5126, type: 'VEC3', count: 3 }],
  meshes: [{ primitives: Array.from({ length: parts }, () => ({ attributes: { POSITION: 0 } })) }],
  nodes: Array.from({ length: count }, () => node),
  ...extra,
});
const instancing = (attribute: string, accessor: number) => ({ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { [attribute]: accessor } } } });

/** `count` buffer views that all show the same 4 MB, each with a corner of its own. */
function sharedViews(count: number): string {
  const byteLength = 4 * 1024 * 1024;
  return JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    buffers: [{ uri: `data:;base64,${Buffer.alloc(byteLength).toString('base64')}`, byteLength }],
    bufferViews: Array.from({ length: count }, () => ({ buffer: 0, byteLength })),
    accessors: Array.from({ length: count }, (_, i) => ({ bufferView: i, componentType: 5126, type: 'VEC3', count: 3 })),
    meshes: [{ primitives: Array.from({ length: count }, (_, i) => ({ attributes: { POSITION: i } })) }],
    nodes: [{ mesh: 0 }],
  });
}

describe('what a glTF file may also hold', () => {
  const plain = box(1, 2, 3);
  const floats = (values: readonly number[]): Packed => ({ data: new Float32Array(values), type: 'VEC3', count: values.length / 3 });
  const corner: Packed = { data: new Uint16Array(plain.indices), type: 'SCALAR', count: plain.indices.length };
  const primitive = { primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] };
  const same = async (text: string, wanted = glb([plain])) => {
    const [actual, expected] = [await upload('a.gltf', text), await upload('a.glb', wanted)];
    expect(actual.indices).toHaveLength(expected.indices.length);
    expectClose(shape(actual), shape(expected));
    expect(inspect(actual)).toMatchObject({ closed: true });
  };

  it.each([[false, 100], [true, 32767 / 3]])('reads quantised positions, normalized: %s', async (normalized, steps) => {
    // Four numbers for each corner: an element starts every four bytes.
    const data = new Int16Array(8 * 4);
    plain.positions.forEach((value, i) => (data[Math.floor(i / 3) * 4 + (i % 3)] = Math.round(value * steps)));
    const scale = Array(3).fill(normalized ? 3 : 1 / steps);
    await same(packed([{ data, type: 'VEC3', count: 8, stride: 8, normalized }, corner], {
      extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'],
      meshes: [primitive], nodes: [{ mesh: 0, scale }], scenes: [{ nodes: [0] }],
    }));
  });

  it('places every instance of a mesh', async () => {
    await same(packed([floats(plain.positions), corner, floats([0, 0, 0, 5, 0, 0])], {
      extensionsUsed: ['EXT_mesh_gpu_instancing'],
      meshes: [primitive],
      nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } } }],
      scenes: [{ nodes: [0] }],
    }), glb([plain, { ...plain, translation: [5, 0, 0] }]));
  });

  it('takes a skinned mesh in its bind pose, whatever its bones do', async () => {
    const weights = new Float32Array(8 * 4).map((_, i) => (i % 4 === 0 ? 1 : 0));
    await same(packed([
      floats(plain.positions), corner,
      { data: new Uint8Array(8 * 4), type: 'VEC4', count: 8 }, { data: weights, type: 'VEC4', count: 8 },
    ], {
      meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 1 }] }],
      nodes: [{ mesh: 0, skin: 0 }, { translation: [0, 0, 9], scale: [4, 1, 1] }],
      skins: [{ joints: [1] }],
      scenes: [{ nodes: [0, 1] }],
    }));
  });
});

describe('files that are wrong or lie', () => {
  const cases: [ObjectLoadErrorCode, string, string, () => BlobPart][] = [
    ['parse-failed', 'an STL that claims 4 billion triangles', 'a.stl', () => stl(corners(zUpBox), 4e9)],
    ['parse-failed', 'a cut off binary STL', 'a.stl', () => cut('model.stl', 0.5)],
    ['parse-failed', 'a cut off text STL', 'a.stl', () => 'solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\n'],
    ['parse-failed', 'an STL with NaN', 'a.stl', () => stl([NaN, 0, 0, 1, 0, 0, 0, 1, 0])],
    ['empty', 'an STL without triangles', 'a.stl', () => stl([])],
    ['parse-failed', 'a PLY that claims 4 billion faces', 'a.ply', () => ply(4e9)],
    ['parse-failed', 'a PLY that claims 4 billion vertices', 'a.ply', () => ply(1, '', 4e9)],
    ['parse-failed', 'a PLY with a negative count', 'a.ply', () => ply(-1)],
    ['parse-failed', 'a cut off binary PLY', 'a.ply', () => cut('model.ply', 0.7)],
    ['parse-failed', 'a cut off text PLY', 'a.ply', () => ply(2, '0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n')],
    ['parse-failed', 'a PLY face of five corners', 'a.ply', () => ply(1, '0 0 0\n1 0 0\n0 1 0\n5 0 1 2 0 1\n')],
    ['parse-failed', 'a PLY face of a missing vertex', 'a.ply', () => ply(1, '0 0 0\n1 0 0\n0 1 0\n3 0 1 9\n')],
    ['parse-failed', 'a PLY with NaN', 'a.ply', () => ply(1, 'nan 0 0\n1 0 0\n0 1 0\n3 0 1 2\n')],
    ['parse-failed', 'a PLY without a header', 'a.ply', () => 'ply\nnothing'],
    ['empty', 'a point cloud', 'a.ply', () => ply(0, '0 0 0\n1 0 0\n0 1 0\n')],
    ['parse-failed', 'an OBJ with NaN', 'a.obj', () => `${triangle}v nan 0 0\nf 1 2 4\n`],
    ['parse-failed', 'an FBX with NaN', 'a.fbx', () => fbx({ positions: [NaN, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] })],
    ['empty', 'an FBX without meshes', 'a.fbx', () => '; FBX 7.4.0 project file\nFBXHeaderExtension:  {\n\tFBXVersion: 7400\n}\nObjects:  {\n}\nConnections:  {\n\tC: "OO",1,0\n}\n'],
    ['unsupported-format', 'an FBX 6 file', 'a.fbx', () => '; FBX 6.1.0 project file\n; ----\nFBXHeaderExtension:  {\n\tFBXVersion: 6100\n}\n'],
    ['parse-failed', 'no FBX at all', 'a.fbx', () => 'hello'],
    ['parse-failed', 'a cut off binary FBX', 'a.fbx', () => cut('model.fbx', 0.4)],
    ['too-large', 'an FBX array that unpacks to 4 GB', 'a.fbx', () => packedFbx(5e8)],
    ['too-many-triangles', 'a GLB that claims 4 billion vertices', 'a.glb', () => changed('model.glb', (json) => (json.accessors[0].count = 4e9))],
    ['too-many-triangles', 'a GLB accessor without data that claims 4 billion', 'a.glb', () => changed('model.glb', (json) => {
      json.accessors[0] = { componentType: 5126, type: 'VEC3', count: 4e9 };
    })],
    ['too-many-triangles', 'GLB nodes that together claim over 3,000,000 instances', 'a.glb', () => changed('model.glb', (json) => {
      json.accessors.push({ componentType: 5126, type: 'VEC3', count: 2e6 });
      const instancing = { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: json.accessors.length - 1 } } };
      json.nodes = [0, 1].map(() => ({ mesh: 0, extensions: instancing }));
    })],
    ['too-large', 'Meshopt data that claims to unpack to 4 GB', 'a.glb', () => changed('model-meshopt.glb', (json) => {
      json.bufferViews[0].extensions.EXT_meshopt_compression.count = 4e8;
    })],
    ['parse-failed', 'damaged Meshopt data', 'a.glb', () => changed('model-meshopt.glb', (json) => {
      json.bufferViews[0].extensions.EXT_meshopt_compression.byteLength = 20;
    })],
    ['parse-failed', 'damaged Draco data', 'a.glb', () => changed('model-draco.glb', (json) => (json.bufferViews[0].byteLength = 40))],
    ['parse-failed', 'a cut off Draco file', 'a.glb', () => cut('model-draco.glb', 0.7)],
    ['parse-failed', 'an outside address for Meshopt data', 'a.glb', () => changed('model-meshopt.glb', (json) => {
      json.buffers[1].uri = 'http://example.invalid/a.bin';
    })],
    ['too-many-triangles', 'an OBJ face of 3,000,003 corners over two lines', 'a.obj',
      () => `${triangle}f${' 1'.repeat(1_500_000)} \\\r\n${' 2'.repeat(1_500_003)}\n`],
    ['too-many-triangles', 'an OBJ line of over 9,000,000 corners', 'a.obj', () => `${triangle}l${' 1'.repeat(9_000_003)}\n`],
    ['too-many-triangles', 'an OBJ file of over 100,000 objects', 'a.obj', () => triangle + 'o a\nf 1 2 3\n'.repeat(100_001)],
    ['too-many-triangles', '1,000 glTF nodes of a mesh of 1,000 parts', 'a.gltf', () => manyParts(1000, 1000)],
    ['too-many-triangles', 'over 100,000 glTF nodes', 'a.gltf', () => manyParts(100_001, 0)],
    ['too-many-triangles', '200,000 glTF instances of a mesh of 50 parts', 'a.gltf', () => manyParts(1, 50, {
      extensionsUsed: ['EXT_mesh_gpu_instancing'],
      accessors: [{ componentType: 5126, type: 'VEC3', count: 3 }, { componentType: 5126, type: 'VEC3', count: 200_000 }],
    }, instancing('TRANSLATION', 1))],
    ['too-large', '200 glTF buffer views over the same 4 MB', 'a.gltf', () => sharedViews(200)],
    ['parse-failed', 'a glTF buffer address that is a list', 'a.gltf', () => manyParts(1, 1, { buffers: [{ uri: ['data:,'], byteLength: 36 }] })],
    ['too-large', 'an FBX array that unpacks to 800 MB behind an empty record', 'a.fbx', () => emptyRecordFirst(packedFbx(1e8))],
    ['too-large', 'a text FBX of over 100 MB', 'a.fbx', () => new Uint8Array(100 * 1024 * 1024 + 1)],
    ['too-many-triangles', 'a text FBX of over 27,000,000 numbers', 'a.fbx', () => fbx(zUpBox) + ','.repeat(27_000_000)],
    ['parse-failed', 'a PLY prism with two ends of five corners', 'a.ply', () => prismPly()],
    ['parse-failed', 'the same prism in binary', 'a.ply', () => prismPly(true)],
  ];

  it('refuses an OBJ file with too many corners before the loader builds anything', async () => {
    const parse = vi.spyOn(OBJLoader.prototype, 'parse');
    const face = `${triangle}f${' 1'.repeat(1_500_000)} \\\n${' 2'.repeat(1_500_003)}\n`;
    expect(await refused(upload('a.obj', face))).toBe('too-many-triangles');
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });

  it('says nothing of the engine about a model that is nested too deeply', async () => {
    const count = 30_000;
    const nodes = Array.from({ length: count }, (_, i) => (i === count - 1 ? { mesh: 0 } : { children: [i + 1] }));
    const error = await upload('a.gltf', manyParts(1, 1, { scenes: [{ nodes: [0] }], nodes })).catch((thrown: unknown) => thrown);
    expect((error as Error).message).toBe('This model is too complex to open. Simplify it or join its parts.');
  });

  it('reads of the instances of a glTF node only where they are', async () => {
    const binary = changed('model.glb', (json) => {
      json.accessors.push({ componentType: 5126, type: 'VEC3', count: 1 }, { componentType: 5126, type: 'VEC3', count: 4e9 });
      const attributes = { TRANSLATION: json.accessors.length - 2, _EXTRA: json.accessors.length - 1 };
      json.extensionsUsed = ['EXT_mesh_gpu_instancing'];
      json.nodes[0].extensions = { EXT_mesh_gpu_instancing: { attributes } };
    });
    expect((await upload('a.glb', binary)).indices.length).toBeGreaterThan(0);
  });

  it.each(cases)('rejects with %s: %s', async (code, _, name, make) => {
    expect(await refused(upload(name, make()))).toBe(code);
  });
});

describe('large models', () => {
  it('simplifies a model of over 500,000 triangles and keeps it closed, with its edges hard', async () => {
    const large = griddedBox([1, 2, 3], 220); // 580,800 triangles
    const mesh = await upload('a.stl', stl(large));
    expect(mesh.indices.length / 3).toBeLessThanOrEqual(UPLOAD_MAX_TRIANGLES);
    expect(inspect(mesh)).toMatchObject({ closed: true });
    expect(mesh.simplifiedFrom).toBe(580_800);
    const [x, y, z] = extent(mesh);
    expectClose([y! / x!, z! / x!], [3, 2], 4);
    // Flat sides with hard edges: every normal points along an axis.
    expect(mesh.normals.every((value) => Math.abs(value) < 0.01 || Math.abs(value) > 0.99)).toBe(true);
  }, 30_000);

  it('simplifies roughly what cannot be simplified closely: very many small parts', async () => {
    const tetrahedron = [0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    const many = new Float32Array(130_000 * 36); // 520,000 triangles
    for (let n = 0; n < 130_000; n++) {
      const at = [(n % 50) * 2, (Math.floor(n / 50) % 50) * 2, Math.floor(n / 2500) * 2];
      for (let i = 0; i < 36; i++) many[n * 36 + i] = tetrahedron[i]! + at[i % 3]!;
    }
    const mesh = await upload('a.stl', stl(many));
    expect(inspect(mesh)).toMatchObject({ closed: true });
    const triangles = mesh.indices.length / 3;
    expect(triangles).toBeGreaterThan(0);
    expect(triangles).toBeLessThanOrEqual(UPLOAD_MAX_TRIANGLES);
  }, 30_000);

  it('counts a triangle that is in the file many times once, or the simplifier takes minutes', async () => {
    const one = corners(zUpBox);
    const many = new Float32Array(one.length * 2_000);
    for (let n = 0; n < 2_000; n++) many.set(one, n * one.length);
    expect((await simplify(many, 1_000)).length).toBe(one.length);
  });

  it('says nothing about simplifying a model that was left as it is', async () => {
    expect(await upload('a.stl', stl(corners(zUpBox)))).not.toHaveProperty('simplifiedFrom');
  });

  it('reads a million triangles', async () => {
    const mesh = await upload('a.stl', stl(griddedBox([1, 1, 1], 289))); // 1,002,252 triangles
    expect(mesh.indices.length / 3).toBeLessThanOrEqual(UPLOAD_MAX_TRIANGLES);
  }, 30_000);

  it('refuses an STL of over 3,000,000 triangles by its header', async () => {
    const data = new Uint8Array(84 + 3_000_001 * 50);
    new DataView(data.buffer).setUint32(80, 3_000_001, true);
    expect(await refused(upload('a.stl', data))).toBe('too-many-triangles');
  });
});
