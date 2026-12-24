// Reads the faces of a PLY file. Like STL it has no up direction of its own, and Z becomes Y here.

import { Mesh, type Object3D } from 'three';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { ObjectLoadError, UPLOAD_READ_TRIANGLES } from '../../../contracts/geometry';

const SIZES: Readonly<Record<string, number>> = {
  char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8,
};
/** How a DataView reads each of them, for the length of a list. */
const GETTERS = {
  char: 'getInt8', uchar: 'getUint8', int8: 'getInt8', uint8: 'getUint8',
  short: 'getInt16', ushort: 'getUint16', int16: 'getInt16', uint16: 'getUint16',
  int: 'getInt32', uint: 'getUint32', int32: 'getInt32', uint32: 'getUint32',
  float: 'getFloat32', float32: 'getFloat32', double: 'getFloat64', float64: 'getFloat64',
} as const;

interface Property { readonly name: string; readonly type: string; readonly countType?: string }
interface Element { name: string; count: number; bytes: number; properties: Property[] }
/** Colours, normals and texture places are not used, and the loader does not collect properties that it does not know. */
const UNUSED = Object.fromEntries(['red', 'diffuse_red', 'r', 'diffuse_r', 'texcoord', 'nx', 'normalx', 's', 'u', 'texture_u', 'tx']
  .map((name) => [name, `unused_${name}`]));

export async function readPly(file: File): Promise<Object3D> {
  const data = await file.arrayBuffer();
  const { vertices, faces, header, elements } = checkHeader(data);
  checkCorners(data, header, elements);
  const loader = new PLYLoader();
  loader.setPropertyNameMapping(UNUSED);
  const geometry = loader.parse(data);
  // The loader stops quietly where a text file is cut off.
  if (geometry.getAttribute('position').count !== vertices || (geometry.getIndex()?.count ?? 0) < faces * 3) throw cutOrCorners();
  return new Mesh(geometry.rotateX(-Math.PI / 2));
}

const cutOrCorners = () =>
  new ObjectLoadError('parse-failed', 'The PLY file is cut off, or its faces have more than four corners');

/**
 * The loader leaves out faces with more than four corners without a word, so every face is looked at first, as the loader
 * reads them: a text file word by word, a binary file value by value.
 */
function checkCorners(data: ArrayBuffer, header: string, elements: readonly Element[]): void {
  const ascii = /^format +ascii/m.test(header);
  const little = /^format +binary_little_endian/m.test(header);
  const view = new DataView(data);
  const words = ascii ? new TextDecoder().decode(data.slice(header.length)).matchAll(/\S+/g) : null;
  const word = () => {
    const next = words!.next();
    if (next.done) throw cutOrCorners();
    return next.value[0];
  };
  let at = header.length;
  for (const element of elements) {
    for (let i = 0; i < element.count; i++) {
      for (const { name, type, countType } of element.properties) {
        let values = 1;
        if (countType !== undefined) {
          values = ascii ? parseInt(word()) : view[GETTERS[countType as keyof typeof GETTERS]](at, little);
          at += SIZES[countType]!;
          if (values > 4 && element.name === 'face' && (name === 'vertex_indices' || name === 'vertex_index')) throw cutOrCorners();
        }
        if (ascii) for (let k = 0; k < values; k++) word();
        else at += Math.max(0, values) * SIZES[type]!;
      }
    }
    if (element.name === 'face') return;
  }
}

/** The loader allocates and reads as much as the header says, so the header has to fit the file. */
function checkHeader(data: ArrayBuffer): { vertices: number; faces: number; header: string; elements: Element[] } {
  const damaged = () => new ObjectLoadError('parse-failed', 'The PLY file is cut off or damaged');
  const start = new TextDecoder('latin1').decode(data.slice(0, 65536));
  // As the loader, this takes "end_header" for the end only as a whole line.
  const header = /^ply[\r\n](?:[\s\S]*?[\r\n])??end_header(\r\n|\r|\n)/.exec(start)?.[0];
  if (header === undefined) throw damaged();
  const ascii = /^format +ascii/m.test(header);

  const elements: Element[] = [];
  for (const line of header.split(/[\r\n]+/)) {
    const [word, ...values] = line.trim().split(/\s+/);
    if (word === 'element') {
      const count = Number(values[1]);
      if (!Number.isSafeInteger(count) || count < 0) throw damaged();
      elements.push({ name: values[0]!, count, bytes: 0, properties: [] });
    } else if (word === 'property') {
      // A list takes at least its count. In a text file every value takes a digit and a space.
      const list = values[0] === 'list';
      const size = SIZES[list ? values[1]! : values[0]!];
      const element = elements.at(-1);
      if (size === undefined || !element || (list && SIZES[values[2]!] === undefined)) throw damaged();
      element.bytes += ascii ? 2 : size;
      element.properties.push(list
        ? { countType: values[1]!, type: values[2]!, name: values[3]! }
        : { type: values[0]!, name: values[1]! });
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
  return { vertices, faces, header, elements };
}
