// Reads the meshes of an FBX file, at their places and with Y up, which the loader takes from the file.

import { LoadingManager, Texture, type Loader, type Object3D } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { ObjectLoadError, UPLOAD_MAX_BYTES } from '../../../contracts/geometry';

const BINARY = 'Kaydara FBX Binary  \0';
/** Bytes of one value of a property that has one size, and of one element of an array. */
const VALUE: Readonly<Record<string, number>> = { C: 1, Y: 2, I: 4, F: 4, D: 8, L: 8 };
const ELEMENT: Readonly<Record<string, number>> = { b: 1, c: 1, i: 4, f: 4, d: 8, l: 8 };

/**
 * The loader allocates what a packed array of a binary file says it unpacks to, so those sizes are added up first. It
 * reads the records in the order in which they lie in the file, and so does this.
 */
function checkPackedArrays(data: ArrayBuffer): void {
  const view = new DataView(data);
  const text = (at: number, length: number) => String.fromCharCode(...new Uint8Array(data, at, length));
  if (data.byteLength < 27 || text(0, BINARY.length) !== BINARY) return;
  const wide = view.getUint32(23, true) >= 7500;
  const word = wide ? 8 : 4;
  const number = (at: number) => wide ? Number(view.getBigUint64(at, true)) : view.getUint32(at, true);
  const ends: number[] = [];
  let unpacked = 0;
  for (let at = 27; at + word * 3 < data.byteLength;) {
    while (ends.length > 0 && at >= ends.at(-1)!) ends.pop();
    const end = number(at);
    const properties = number(at + word);
    at += word * 3 + 1 + view.getUint8(at + word * 3);
    if (end === 0) {
      // Behind the last record at the top comes the footer.
      if (ends.length === 0) return;
      continue;
    }
    ends.push(end);
    for (let i = 0; i < properties; i++) {
      const type = text(at, 1);
      at += 1;
      if (type === 'S' || type === 'R') at += 4 + view.getUint32(at, true);
      else if (VALUE[type]) at += VALUE[type];
      else if (ELEMENT[type]) {
        const size = view.getUint32(at, true) * ELEMENT[type];
        const packed = view.getUint32(at + 4, true) !== 0;
        if (packed) unpacked += size;
        at += 12 + (packed ? view.getUint32(at + 8, true) : size);
      } else return; // The loader stops here with its own error.
      if (unpacked > 4 * UPLOAD_MAX_BYTES) throw new ObjectLoadError('too-large', 'The compressed data unpacks to too much');
    }
  }
}

export async function readFbx(file: File): Promise<Object3D> {
  const data = await file.arrayBuffer();
  checkPackedArrays(data);
  // Textures need a document and can point to other files. This stands in for the loader of every one of them.
  const manager = new LoadingManager();
  manager.addHandler(/./, { path: '', setPath() {}, load: () => new Texture() } as unknown as Loader);
  // The loader asks for the window size when the file has a camera, and a worker has no window.
  const scope = globalThis as { window?: unknown };
  const hadWindow = 'window' in scope;
  if (!hadWindow) scope.window = { innerWidth: 1, innerHeight: 1 };
  try {
    return new FBXLoader(manager).parse(data, '');
  } catch (error) {
    if (error instanceof Error && error.message.includes('version not supported')) {
      throw new ObjectLoadError('unsupported-format', 'This FBX version is too old. FBX 7.0 or newer can be opened.');
    }
    throw error;
  } finally {
    if (!hadWindow) delete scope.window;
  }
}
