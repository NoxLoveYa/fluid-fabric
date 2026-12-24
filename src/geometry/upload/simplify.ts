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

  // A triangle that is in the file many times stalls the simplifier for minutes, and its copies add nothing to see.
  const once = withoutCopies(indices);
  // The simplifier refuses a target above what it is given.
  const target = Math.min(limit * 3, once.length);
  // This keeps closed surfaces closed.
  let [result] = MeshoptSimplifier.simplify(once, vertices, 3, target, ERROR);
  // Very many small parts or very rough detail can keep it above the limit. Then the shape counts for less.
  if (result.length > target) [result] = MeshoptSimplifier.simplifySloppy(once, vertices, 3, null, target, 1);
  if (result.length === 0 || result.length > target) {
    throw new ObjectLoadError('too-many-triangles', `The model could not be simplified to ${limit} triangles`);
  }

  const simpler = new Float32Array(result.length * 3);
  for (let i = 0; i < result.length; i++) {
    for (let k = 0; k < 3; k++) simpler[i * 3 + k] = vertices[result[i]! * 3 + k]!;
  }
  return simpler;
}

/** Leaves out every triangle that an earlier one repeats. One that faces the other way is a face of its own and stays. */
function withoutCopies(indices: Uint32Array): Uint32Array {
  // Each triangle from its lowest corner on, so that copies are written alike.
  const turned = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    turned.set(a <= b && a <= c ? [a, b, c] : b <= c ? [b, c, a] : [c, a, b], i);
  }
  // The same welding as for the corners, over the three numbers of a triangle.
  const first = MeshoptSimplifier.generatePositionRemap(new Float32Array(turned.buffer), 3);
  let used = 0;
  for (let t = 0; t < first.length; t++) if (first[t] === t) turned.copyWithin(used++ * 3, t * 3, t * 3 + 3);
  return turned.subarray(0, used * 3);
}
