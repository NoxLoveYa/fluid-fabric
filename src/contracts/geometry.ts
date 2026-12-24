// file: src/contracts/geometry.ts
import type { ObjectKind } from './settings';

/** Already normalised: centred on the origin and inside a sphere of radius 1. */
export interface ObjectMeshData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly topology: FabricTopology;
  /** Triangles in the file of an imported model that was simplified. */
  readonly simplifiedFrom?: number;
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
  | { readonly kind: 'upload'; readonly file: File; readonly placement?: ModelPlacement };

/** How the user has put an imported model. */
export interface ModelPlacement {
  /** Quarter turns, one after the other, each about an axis of the scene and counter-clockwise seen from its positive end. */
  readonly turns: readonly ('x' | 'y' | 'z')[];
  /** The way the sleeve runs, after the turns. 'auto' takes the longest side. */
  readonly axis: 'auto' | 'x' | 'y' | 'z';
}

export type ObjectLoadErrorCode = 'unsupported-format' | 'too-large' | 'too-many-triangles' | 'empty' | 'parse-failed';
export class ObjectLoadError extends Error {
  constructor(readonly code: ObjectLoadErrorCode, message: string) {
    super(message);
    this.name = 'ObjectLoadError';
  }
}
/** Every file is one model with everything inside. */
export const UPLOAD_FORMATS = ['glb', 'gltf', 'obj', 'stl', 'ply', 'fbx'] as const;
export const UPLOAD_MAX_BYTES = 150 * 1024 * 1024;
/** A model with more triangles than this is simplified to it. */
export const UPLOAD_MAX_TRIANGLES = 500_000;
/** A model with more triangles than this is refused. */
export const UPLOAD_READ_TRIANGLES = 3_000_000;

/**
 * Exported as `buildObject` from src/geometry/index.ts. Rejects with ObjectLoadError.
 * An abort of `signal` ends the reading of an upload and rejects with the reason of the signal.
 */
export type BuildObject = (source: ObjectSource, signal?: AbortSignal) => Promise<ObjectMeshData>;
