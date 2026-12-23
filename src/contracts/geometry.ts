// file: src/contracts/geometry.ts
import type { ObjectKind } from './settings';

/** Already normalised: centred on the origin and inside a sphere of radius 1. */
export interface ObjectMeshData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly topology: FabricTopology;
}

/** How the fabric is generated around the object. */
export type FabricTopology =
  | {
      readonly kind: 'tube';
      /** Points on the closed centre line, xyz packed, without a repeated last point. */
      readonly centreLine: Float32Array;
      readonly radius: number;
    }
  | { readonly kind: 'sleeve'; readonly axis: 'x' | 'y' | 'z' };

export type ObjectSource =
  | { readonly kind: Exclude<ObjectKind, 'upload'> }
  | { readonly kind: 'upload'; readonly file: File };

export type ObjectLoadErrorCode = 'unsupported-format' | 'too-large' | 'too-many-triangles' | 'empty' | 'parse-failed';
export class ObjectLoadError extends Error {
  constructor(readonly code: ObjectLoadErrorCode, message: string) {
    super(message);
    this.name = 'ObjectLoadError';
  }
}
export const UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
export const UPLOAD_MAX_TRIANGLES = 500_000;

/** Exported as `buildObject` from src/geometry/index.ts. Rejects with ObjectLoadError. */
export type BuildObject = (source: ObjectSource) => Promise<ObjectMeshData>;
