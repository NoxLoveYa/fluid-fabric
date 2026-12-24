// Reads the faces of a PLY file. Like STL it has no up direction of its own, and Z becomes Y here.

import { Mesh, type Object3D } from 'three';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { ObjectLoadError, UPLOAD_READ_TRIANGLES } from '../../../contracts/geometry';

const SIZES: Readonly<Record<string, number>> = {
  char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8,
};
/** Colours, normals and texture places are not used, and the loader does not collect properties that it does not know. */
const UNUSED = Object.fromEntries(['red', 'diffuse_red', 'r', 'diffuse_r', 'texcoord', 'nx', 'normalx', 's', 'u', 'texture_u', 'tx']
  .map((name) => [name, `unused_${name}`]));

export async function readPly(file: File): Promise<Object3D> {
  const data = await file.arrayBuffer();
  const { vertices, faces } = checkHeader(data);
  const loader = new PLYLoader();
  loader.setPropertyNameMapping(UNUSED);
  const geometry = loader.parse(data);
  // The loader stops quietly where a text file is cut off, and leaves out faces with more than four corners.
  if (geometry.getAttribute('position').count !== vertices || (geometry.getIndex()?.count ?? 0) < faces * 3) {
    throw new ObjectLoadError('parse-failed', 'The PLY file is cut off, or its faces have more than four corners');
  }
  return new Mesh(geometry.rotateX(-Math.PI / 2));
}

/** The loader allocates and reads as much as the header says, so the header has to fit the file. */
function checkHeader(data: ArrayBuffer): { vertices: number; faces: number } {
  const damaged = () => new ObjectLoadError('parse-failed', 'The PLY file is cut off or damaged');
  const start = new TextDecoder('latin1').decode(data.slice(0, 65536));
  const header = /^ply[\r\n][\s\S]*?end_header(\r\n|\r|\n)/.exec(start)?.[0];
  if (header === undefined) throw damaged();
  const ascii = /^format +ascii/m.test(header);

  const elements: { name: string; count: number; bytes: number }[] = [];
  for (const line of header.split(/[\r\n]+/)) {
    const [word, ...values] = line.trim().split(/\s+/);
    if (word === 'element') {
      const count = Number(values[1]);
      if (!Number.isSafeInteger(count) || count < 0) throw damaged();
      elements.push({ name: values[0]!, count, bytes: 0 });
    } else if (word === 'property') {
      // A list takes at least its count. In a text file every value takes a digit and a space.
      const size = SIZES[values[0] === 'list' ? values[1]! : values[0]!];
      const element = elements.at(-1);
      if (size === undefined || !element) throw damaged();
      element.bytes += ascii ? 2 : size;
    }
  }
  // The last value of a text file needs no space after it.
  const needed = elements.reduce((sum, { count, bytes }) => sum + count * Math.max(bytes, 1), ascii ? -1 : 0);
  if (needed > data.byteLength - header.length) throw damaged();

  const count = (name: string) => elements.find((element) => element.name === name)?.count ?? 0;
  const [vertices, faces] = [count('vertex'), count('face')];
  if (faces > UPLOAD_READ_TRIANGLES || vertices > 3 * UPLOAD_READ_TRIANGLES) {
    throw new ObjectLoadError('too-many-triangles', `The model has more than ${UPLOAD_READ_TRIANGLES} triangles`);
  }
  // A point cloud has no surface.
  if (faces === 0 || vertices === 0) throw new ObjectLoadError('empty', 'The model has no surface');
  return { vertices, faces };
}
