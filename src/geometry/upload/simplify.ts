// Brings a large model down to the number of triangles that the app works with (meshoptimizer, MIT).

import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import { ObjectLoadError } from '../../contracts/geometry';

/** How far the surface may move, as a part of the size of the model. */
const ERROR = 0.01;

/** Takes and returns three corners for each triangle. May change the given array. */
export async function simplify(corners: Float32Array, limit: number): Promise<Float32Array> {
  await MeshoptSimplifier.ready;
  // -0 and 0 are one place, and the welding compares bytes.
  for (let i = 0; i < corners.length; i++) corners[i]! += 0;

  // The simplifier can only collapse edges that triangles share, so corners at one place become one vertex.
  const first = MeshoptSimplifier.generatePositionRemap(corners, 3);
  const indices = new Uint32Array(first.length);
  const positions = new Float32Array(corners.length);
  let used = 0;
  for (let i = 0; i < first.length; i++) {
    if (first[i] !== i) {
      indices[i] = indices[first[i]!]!;
      continue;
    }
    for (let k = 0; k < 3; k++) positions[used * 3 + k] = corners[i * 3 + k]!;
    indices[i] = used++;
  }
  const vertices = positions.subarray(0, used * 3);

  const target = limit * 3;
  // This keeps closed surfaces closed.
  let [result] = MeshoptSimplifier.simplify(indices, vertices, 3, target, ERROR);
  // Very many small parts or very rough detail can keep it above the limit. Then the shape counts for less.
  if (result.length > target) [result] = MeshoptSimplifier.simplifySloppy(indices, vertices, 3, null, target, 1);
  if (result.length === 0 || result.length > target) {
    throw new ObjectLoadError('too-many-triangles', `The model could not be simplified to ${limit} triangles`);
  }

  const simpler = new Float32Array(result.length * 3);
  for (let i = 0; i < result.length; i++) {
    for (let k = 0; k < 3; k++) simpler[i * 3 + k] = vertices[result[i]! * 3 + k]!;
  }
  return simpler;
}
