// Reads the faces of a Wavefront OBJ file. Its material library is ignored.

import type { Object3D } from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { ObjectLoadError } from '../../contracts/geometry';

export async function readObj(text: string): Promise<Object3D> {
  // The loader skips lines that it does not know, so a binary file would pass as an empty model.
  if (text.includes('\0')) throw new ObjectLoadError('parse-failed', 'The file is not a text OBJ file');
  return new OBJLoader().parse(text);
}
