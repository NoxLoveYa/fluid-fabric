// A model file of the user becomes a normalised object. Materials and textures of the file are ignored.

import type { Object3D } from 'three';
import { BufferAttribute, BufferGeometry } from 'three';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  ObjectLoadError, UPLOAD_FORMATS, UPLOAD_MAX_BYTES, UPLOAD_MAX_TRIANGLES, type ObjectMeshData,
} from '../../contracts/geometry';
import { bounds, fit, inspect } from '../mesh/mesh';
import { cross, length, read, sub } from '../mesh/vec3';
import { longestAxis } from './placement';
import { collectTriangles } from './triangles';

/** Faces that meet at a sharper angle than this keep a hard edge. */
const CREASE_ANGLE = (50 * Math.PI) / 180;
const SIZE = 0.98;

type Reader = (file: File) => Promise<Object3D>;
const gltf = async (): Promise<Reader> => (await import('./formats/gltf')).readGltf;
/** Each loader is loaded only when a file of its format is opened. */
const READERS: Readonly<Record<(typeof UPLOAD_FORMATS)[number], () => Promise<Reader>>> = {
  glb: gltf,
  gltf,
  obj: async () => (await import('./formats/obj')).readObj,
  stl: async () => (await import('./formats/stl')).readStl,
  ply: async () => (await import('./formats/ply')).readPly,
  fbx: async () => (await import('./formats/fbx')).readFbx,
};

export async function buildUpload(file: File): Promise<ObjectMeshData> {
  if (file.size > UPLOAD_MAX_BYTES) {
    throw new ObjectLoadError('too-large', `The file is larger than ${UPLOAD_MAX_BYTES / 1024 / 1024} MB`);
  }
  const format = UPLOAD_FORMATS.find((name) => file.name.toLowerCase().endsWith(`.${name}`));
  if (format === undefined) {
    throw new ObjectLoadError('unsupported-format', `Only ${UPLOAD_FORMATS.join(', ').toUpperCase()} files can be opened`);
  }
  const reader = await READERS[format]();

  try {
    return await normalise(collectTriangles(await reader(file)));
  } catch (error) {
    if (error instanceof ObjectLoadError) throw error;
    // Very deep nesting and very large arrays end in a RangeError of the engine. A file that is cut off can also end in
    // one, which speaks of bounds instead.
    if (error instanceof RangeError && /call stack|allocation|array length|buffer length|string length/i.test(error.message)) {
      throw new Error('This model is too complex to open. Simplify it or join its parts.');
    }
    throw new ObjectLoadError('parse-failed', `The file could not be read: ${error instanceof Error ? error.message : error}`);
  }
}

/** Takes three corners for each triangle, without an index. */
async function normalise(corners: Float32Array): Promise<ObjectMeshData> {
  if (!corners.every(Number.isFinite)) throw new ObjectLoadError('parse-failed', 'The model has invalid coordinates');
  const empty = () => new ObjectLoadError('empty', 'The model has no surface');
  const { low, high } = bounds(corners);
  const extent = high.map((value, k) => value - low[k]!);
  if (corners.length === 0 || !(Math.max(...extent) > 0)) throw empty();
  const inFile = corners.length / 9;
  if (inFile > UPLOAD_MAX_TRIANGLES) {
    corners = await (await import('./simplify')).simplify(corners, UPLOAD_MAX_TRIANGLES);
  }
  fit(corners, SIZE);

  let kept = 0;
  for (let t = 0; t < corners.length / 9; t++) {
    const a = read(corners, t * 3);
    if (length(cross(sub(read(corners, t * 3 + 1), a), sub(read(corners, t * 3 + 2), a))) <= 1e-9) continue;
    corners.copyWithin(kept * 9, t * 9, t * 9 + 9);
    kept++;
  }
  if (kept === 0) throw empty();
  const solid = corners.slice(0, kept * 9);

  // A closed model that is inside out would be drawn from the inside.
  const { closed, volume } = inspect({ positions: solid, indices: Uint32Array.from({ length: kept * 3 }, (_, i) => i) });
  if (closed && volume < 0) {
    for (let t = 0; t < kept; t++) {
      const second = solid.slice(t * 9 + 3, t * 9 + 6);
      solid.copyWithin(t * 9 + 3, t * 9 + 6, t * 9 + 9);
      solid.set(second, t * 9 + 6);
    }
  }

  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(solid, 3));
  const merged = mergeVertices(toCreasedNormals(geometry, CREASE_ANGLE), 1e-5);
  const positions = merged.getAttribute('position').array as Float32Array;

  return {
    positions,
    normals: merged.getAttribute('normal').array as Float32Array,
    indices: Uint32Array.from(merged.getIndex()!.array),
    topology: { kind: 'sleeve', axis: longestAxis(extent) },
    ...(inFile > UPLOAD_MAX_TRIANGLES && { simplifiedFrom: inFile }),
  };
}
