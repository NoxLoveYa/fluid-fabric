// Reads the faces of a Wavefront OBJ file. Its material library is ignored.

import type { Object3D } from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { ObjectLoadError, UPLOAD_READ_TRIANGLES } from '../../../contracts/geometry';

/** The loader keeps an object for every object, group and material line. */
const MAX_PARTS = 100_000;

export async function readObj(file: File): Promise<Object3D> {
  const text = await file.text();
  // The loader skips lines that it does not know, so a binary file would pass as an empty model.
  if (text.includes('\0')) throw new ObjectLoadError('parse-failed', 'The file is not a text OBJ file');
  check(text);
  return new OBJLoader().parse(text);
}

/**
 * The loader collects the corners of every face, line and point in plain arrays, however large they grow, so they are
 * counted first, in the lines as the loader joins them.
 */
function check(text: string): void {
  const joined = text.replace(/\r\n/g, '\n').replace(/\\\n/g, '');
  let triangles = 0;
  let parts = 0;
  // Only a newline ends a line for the loader.
  for (const [, word, rest] of joined.matchAll(/(?<![^\n])[^\S\n]*(f|l|p|o|g|usemtl )([^\n]*)/g)) {
    if (word === 'f' || word === 'l' || word === 'p') {
      let corners = 0;
      for (const _ of rest!.matchAll(/\S+/g)) corners++;
      // Lines and points have no surface, and count by their corners.
      triangles += word === 'f' ? Math.max(0, corners - 2) : corners / 3;
    } else parts++;
    if (triangles > UPLOAD_READ_TRIANGLES || parts > MAX_PARTS) {
      throw new ObjectLoadError('too-many-triangles', `The model has more than ${UPLOAD_READ_TRIANGLES} triangles or ${MAX_PARTS} parts`);
    }
  }
}
