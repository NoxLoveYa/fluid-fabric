// The objects that every geometry check runs on: the built-in ones and the two test files.

import type { ObjectMeshData, ObjectSource } from '../../../src/contracts/geometry';
import { buildObject } from '../../../src/geometry';
import { buildUpload } from '../../../src/geometry/upload/upload';
import { file, openObj, watertightGlb } from './testFiles';

export const BUILT_IN = [
  'knot', 'sphere', 'vase', 'balloonDog', 'statue', 'dragon', 'koi', 'crystals', 'seashell', 'teapot', 'star',
] as const;
export const OBJECTS = [...BUILT_IN, 'glb', 'obj'] as const;
export type ObjectName = (typeof OBJECTS)[number];

const built = new Map<ObjectName, Promise<ObjectMeshData>>();

/** Every object is built once per test file. */
export function meshOf(name: ObjectName): Promise<ObjectMeshData> {
  const source = (): ObjectSource => {
    if (name === 'glb') return { kind: 'upload', file: file('column.glb', watertightGlb()) };
    if (name === 'obj') return { kind: 'upload', file: file('bowl.obj', openObj()) };
    return { kind: name };
  };
  // An upload is read directly: in the app a worker does it.
  const read = (from: ObjectSource) => (from.kind === 'upload' ? buildUpload(from.file) : buildObject(from));
  const mesh = built.get(name) ?? read(source());
  built.set(name, mesh);
  return mesh;
}
