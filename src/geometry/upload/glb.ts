// Reads the shapes of a binary glTF file.

import type { Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ObjectLoadError } from '../../contracts/geometry';

const MAGIC = 0x46546c67; // "glTF"
const JSON_CHUNK = 0x4e4f534a; // "JSON"
const COMPRESSION = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression'];

export async function readGlb(file: ArrayBuffer): Promise<Object3D> {
  return (await new GLTFLoader().parseAsync(geometryOnly(file), '')).scene;
}

/**
 * The same file without materials, textures, skins and animations. They are not used, and textures would have to be
 * decoded. A file that points to other files is refused, so that opening a model never makes a request.
 */
function geometryOnly(file: ArrayBuffer): ArrayBuffer {
  const view = new DataView(file);
  if (file.byteLength < 20 || view.getUint32(0, true) !== MAGIC || view.getUint32(4, true) !== 2 || view.getUint32(16, true) !== JSON_CHUNK) {
    throw new ObjectLoadError('parse-failed', 'The file is not a binary glTF 2.0 file');
  }
  const jsonEnd = 20 + view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(file.slice(20, jsonEnd)));

  if ((json.extensionsRequired ?? []).some((name: string) => COMPRESSION.includes(name))) {
    throw new ObjectLoadError('unsupported-format', 'Compressed GLB files are not supported');
  }
  for (const buffer of json.buffers ?? []) {
    if (buffer.uri !== undefined && !String(buffer.uri).startsWith('data:')) {
      throw new ObjectLoadError('parse-failed', 'The GLB file needs other files');
    }
  }
  for (const key of ['materials', 'textures', 'images', 'samplers', 'animations', 'skins', 'cameras']) delete json[key];
  for (const node of json.nodes ?? []) {
    delete node.skin;
    delete node.camera;
  }
  for (const mesh of json.meshes ?? []) for (const primitive of mesh.primitives ?? []) delete primitive.material;

  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = Math.ceil(text.length / 4) * 4;
  const rest = new Uint8Array(file, Math.min(jsonEnd, file.byteLength));
  const result = new Uint8Array(20 + padded + rest.length).fill(0x20, 20, 20 + padded);
  const header = new DataView(result.buffer);
  [MAGIC, 2, result.length, padded, JSON_CHUNK].forEach((value, i) => header.setUint32(i * 4, value, true));
  result.set(text, 20);
  result.set(rest, 20 + padded);
  return result.buffer;
}
