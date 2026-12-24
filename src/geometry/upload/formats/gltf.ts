// Reads the shapes of a glTF file, binary or JSON. Only positions and triangles are wanted: everything else is taken out
// of the file before the loader sees it, and what the file declares is checked before anything is allocated for it.

import type { Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ObjectLoadError, UPLOAD_MAX_BYTES, UPLOAD_READ_TRIANGLES } from '../../../contracts/geometry';

const MAGIC = 0x46546c67; // "glTF"
const JSON_CHUNK = 0x4e4f534a; // "JSON"
const DRACO = 'KHR_draco_mesh_compression';
const MESHOPT = ['EXT_meshopt_compression', 'KHR_meshopt_compression'];
const TRIANGLES = 4; // the other triangle modes are strips (5) and fans (6); 0 to 3 are points and lines
/** The loader makes an object for every node and for every part of its mesh. */
const MAX_PARTS = 100_000;

type Json = Record<string, any>;

export async function readGltf(file: File): Promise<Object3D> {
  const data = await file.arrayBuffer();
  const view = new DataView(data);
  const binary = data.byteLength >= 20 && view.getUint32(0, true) === MAGIC;
  if (binary ? view.getUint32(4, true) !== 2 || view.getUint32(16, true) !== JSON_CHUNK : !/\.gltf$/i.test(file.name)) {
    throw new ObjectLoadError('parse-failed', 'The file is not a glTF 2.0 file');
  }
  const jsonEnd = binary ? 20 + view.getUint32(12, true) : data.byteLength;
  const json: Json = JSON.parse(new TextDecoder().decode(data.slice(binary ? 20 : 0, jsonEnd)));
  geometryOnly(json, binary);

  const loader = new GLTFLoader();
  const used: string[] = json.extensionsUsed ?? [];
  if (used.includes(DRACO)) loader.setDRACOLoader(await (await import('./draco')).dracoDecoder());
  if (used.some((name) => MESHOPT.includes(name))) {
    loader.setMeshoptDecoder((await import('three/addons/libs/meshopt_decoder.module.js')).MeshoptDecoder);
  }
  const text = JSON.stringify(json);
  return (await loader.parseAsync(binary ? repack(text, data, jsonEnd) : text, '')).scene;
}

/**
 * Takes out materials, textures, skins, animations and every vertex attribute but the positions: they are not used, and
 * textures would have to be decoded. A file that points to other files is refused, so that opening a model never makes a
 * request.
 */
function geometryOnly(json: Json, binary: boolean): void {
  (json.buffers ?? []).forEach((buffer: Json, i: number) => {
    if (buffer.uri !== undefined && !(typeof buffer.uri === 'string' && buffer.uri.startsWith('data:'))) {
      throw new ObjectLoadError('parse-failed', 'The file needs other files. Export it as one GLB file.');
    }
    // Without an address the loader would ask the server for one. Only the first buffer of a GLB has none by right.
    if (buffer.uri === undefined && !(binary && i === 0)) buffer.uri = 'data:,';
  });
  for (const key of ['materials', 'textures', 'images', 'samplers', 'animations', 'skins', 'cameras']) delete json[key];
  // Each node with instances gets a matrix for each of them.
  const instanced = new Map<Json, number>();
  let instances = 0;
  for (const node of json.nodes ?? []) {
    delete node.skin;
    delete node.camera;
    delete node.weights;
    const instancing = node.extensions?.EXT_mesh_gpu_instancing;
    if (!instancing) continue;
    // The loader reads every attribute that is named, so only those of a placement stay.
    const { TRANSLATION, ROTATION, SCALE } = instancing.attributes ?? {};
    instancing.attributes = JSON.parse(JSON.stringify({ TRANSLATION, ROTATION, SCALE }));
    const count = Math.max(0, ...Object.values(instancing.attributes).map((accessor) => declared(json, accessor, UPLOAD_READ_TRIANGLES)));
    instanced.set(node, count);
    instances += count;
  }
  if (instances > UPLOAD_READ_TRIANGLES) throw tooMany();

  let triangles = 0;
  const vertices = new Map<unknown, number>();
  for (const mesh of json.meshes ?? []) {
    delete mesh.weights;
    mesh.primitives = (mesh.primitives ?? []).filter((primitive: Json) =>
      (primitive.mode ?? TRIANGLES) >= TRIANGLES && primitive.attributes?.POSITION !== undefined);
    for (const primitive of mesh.primitives) {
      delete primitive.material;
      delete primitive.targets;
      primitive.attributes = { POSITION: primitive.attributes.POSITION };
      const draco = primitive.extensions?.[DRACO];
      if (draco) draco.attributes = { POSITION: draco.attributes?.POSITION };

      const points = declared(json, primitive.attributes.POSITION, 3 * UPLOAD_READ_TRIANGLES, 'VEC3');
      vertices.set(primitive.attributes.POSITION, points);
      const corners = primitive.indices === undefined ? points : declared(json, primitive.indices, 3 * UPLOAD_READ_TRIANGLES, 'SCALAR');
      triangles += (primitive.mode ?? TRIANGLES) === TRIANGLES ? Math.floor(corners / 3) : Math.max(0, corners - 2);
    }
  }
  const points = [...vertices.values()].reduce((sum, count) => sum + count, 0);
  if (triangles > UPLOAD_READ_TRIANGLES || points > 3 * UPLOAD_READ_TRIANGLES) throw tooMany();

  // Nodes multiply the parts of their mesh, and instances multiply them again: a matrix for each part and instance.
  let parts = 0;
  let matrices = 0;
  for (const node of json.nodes ?? []) {
    const own: number = json.meshes?.[node.mesh]?.primitives.length ?? 0;
    parts += own;
    matrices += own * (instanced.get(node) ?? 0);
  }
  if ((json.nodes?.length ?? 0) > MAX_PARTS || parts > MAX_PARTS || matrices > UPLOAD_READ_TRIANGLES) throw tooMany();

  let unpacked = 0;
  // The loader copies every view, also one that shares its bytes with others.
  for (const view of json.bufferViews ?? []) {
    let size = whole(view.byteLength ?? 0);
    for (const name of MESHOPT) {
      const packed = view.extensions?.[name];
      if (packed) size = Math.max(size, whole(packed.count) * whole(packed.byteStride));
    }
    unpacked += size;
  }
  if (unpacked > 4 * UPLOAD_MAX_BYTES) throw new ObjectLoadError('too-large', 'The data unpacks to too much');
}

const tooMany = () => new ObjectLoadError('too-many-triangles', `The model has more than ${UPLOAD_READ_TRIANGLES} triangles`);

function whole(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new ObjectLoadError('parse-failed', 'The file declares an impossible size');
  return value as number;
}

/** The number of elements of an accessor, which the loader allocates when the accessor has no data of its own. */
function declared(json: Json, accessor: unknown, most: number, type?: string): number {
  const definition = json.accessors?.[accessor as number];
  if (!definition || (type !== undefined && definition.type !== type)) {
    throw new ObjectLoadError('parse-failed', 'The model refers to missing or wrong data');
  }
  const count = whole(definition.count);
  if (count > most) throw tooMany();
  return count;
}

/** A GLB with another JSON chunk and the same binary chunk. */
function repack(json: string, data: ArrayBuffer, jsonEnd: number): ArrayBuffer {
  const text = new TextEncoder().encode(json);
  const padded = Math.ceil(text.length / 4) * 4;
  const rest = new Uint8Array(data, Math.min(jsonEnd, data.byteLength));
  const result = new Uint8Array(20 + padded + rest.length).fill(0x20, 20, 20 + padded);
  const header = new DataView(result.buffer);
  [MAGIC, 2, result.length, padded, JSON_CHUNK].forEach((value, i) => header.setUint32(i * 4, value, true));
  result.set(text, 20);
  result.set(rest, 20 + padded);
  return result.buffer;
}
