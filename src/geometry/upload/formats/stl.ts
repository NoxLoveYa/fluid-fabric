// Reads an STL file, binary or text. STL has no up direction of its own; in 3D printing it is Z, which becomes Y here.

import { Mesh, type Object3D } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ObjectLoadError, UPLOAD_READ_TRIANGLES } from '../../../contracts/geometry';

export async function readStl(file: File): Promise<Object3D> {
  const data = await file.arrayBuffer();
  check(data);
  return new Mesh(new STLLoader().parse(data).rotateX(-Math.PI / 2));
}

/** The loader trusts the triangle count of a binary file, and takes what it can from a text file that is cut off. */
function check(data: ArrayBuffer): void {
  const damaged = () => new ObjectLoadError('parse-failed', 'The STL file is cut off or damaged');
  if (data.byteLength < 84) throw damaged();
  const count = new DataView(data).getUint32(80, true);
  const length = 84 + count * 50;
  // Told apart as the loader does it: a length that fits is binary, else "solid" at the start means text.
  const text = data.byteLength !== length && /^.{0,4}solid/s.test(String.fromCharCode(...new Uint8Array(data, 0, 10)));
  if (text) {
    if (!new TextDecoder().decode(data.slice(-200)).includes('endsolid')) throw damaged();
    return;
  }
  if (length > data.byteLength) throw damaged();
  if (count > UPLOAD_READ_TRIANGLES) {
    throw new ObjectLoadError('too-many-triangles', `The model has ${count} triangles; the limit is ${UPLOAD_READ_TRIANGLES}`);
  }
}
