// A GLB or OBJ file becomes a normalised object. Materials and textures of the file are ignored.

import type { Object3D } from 'three';
import { BufferAttribute, BufferGeometry } from 'three';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { ObjectLoadError, UPLOAD_MAX_BYTES, type ObjectMeshData } from '../../contracts/geometry';
import { bounds, fit, inspect } from '../mesh/mesh';
import { cross, length, read, sub } from '../mesh/vec3';
import { readGlb } from './glb';
import { readObj } from './obj';
import { collectTriangles } from './triangles';

/** Faces that meet at a sharper angle than this keep a hard edge. */
const CREASE_ANGLE = (50 * Math.PI) / 180;
const SIZE = 0.98;

export async function buildUpload(file: File): Promise<ObjectMeshData> {
  if (file.size > UPLOAD_MAX_BYTES) {
    throw new ObjectLoadError('too-large', `The file is larger than ${UPLOAD_MAX_BYTES / 1024 / 1024} MB`);
  }
  const format = /\.(glb|obj)$/i.exec(file.name)?.[1]?.toLowerCase();
  if (format === undefined) throw new ObjectLoadError('unsupported-format', 'Only GLB and OBJ files can be opened');

  let root: Object3D;
  try {
    root = format === 'glb' ? await readGlb(await file.arrayBuffer()) : await readObj(await file.text());
  } catch (error) {
    if (error instanceof ObjectLoadError) throw error;
    throw new ObjectLoadError('parse-failed', `The file could not be read: ${error instanceof Error ? error.message : error}`);
  }
  return normalise(collectTriangles(root));
}

/** Takes three corners for each triangle, without an index. */
function normalise(corners: Float32Array): ObjectMeshData {
  if (!corners.every(Number.isFinite)) throw new ObjectLoadError('parse-failed', 'The model has invalid coordinates');
  const empty = () => new ObjectLoadError('empty', 'The model has no surface');
  const { low, high } = bounds(corners);
  const extent = high.map((value, k) => value - low[k]!);
  if (corners.length === 0 || !(Math.max(...extent) > 0)) throw empty();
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

  // The sleeve follows the longest side of the box, and stands upright when no side is clearly longer.
  const longest = Math.max(...extent);
  const axis = extent[1]! >= longest * 0.95 ? 'y' : extent[0] === longest ? 'x' : 'z';
  return {
    positions,
    normals: merged.getAttribute('normal').array as Float32Array,
    indices: Uint32Array.from(merged.getIndex()!.array),
    topology: { kind: 'sleeve', axis },
  };
}
