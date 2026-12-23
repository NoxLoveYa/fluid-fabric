// What the main thread and the worker send each other. One set of output arrays goes back and forth as transferable
// buffers: it travels with a frame request and comes back filled.

import type { Settings, TierId } from '../contracts/settings';
import type { SimCommand } from '../contracts/simulation';
import type { RestState } from '../geometry/restState';
import type { MapArrays } from './coupling/maps/write';
import type { SurfaceArrays } from './fabric/surface';
import type { FluidArrays } from './fluid/output';
import type { WorldFrame, WorldResult } from './world';

export interface FrameBuffers extends SurfaceArrays, FluidArrays, MapArrays {
  readonly position: Float32Array<ArrayBuffer>;
  readonly normal: Float32Array<ArrayBuffer>;
  readonly tangent: Float32Array<ArrayBuffer>;
  readonly strain: Float32Array<ArrayBuffer>;
  readonly cellMap: Uint8Array<ArrayBuffer>;
}

export type ToWorker =
  /** A first scene, or a new object in place of the present one. */
  | { readonly type: 'load'; readonly state: RestState; readonly settings: Settings; readonly tier: TierId; readonly seed: number }
  | { readonly type: 'command'; readonly command: SimCommand }
  | { readonly type: 'frame'; readonly input: WorldFrame; readonly settings: Settings | null; readonly buffers: FrameBuffers };

export type FromWorker =
  | { readonly type: 'loaded'; readonly buffers: FrameBuffers }
  /** `written` names the one map that the buffers bring up to date (coupling/maps/write.ts), or is 0. */
  | { readonly type: 'frame'; readonly result: WorldResult; readonly written: number; readonly buffers: FrameBuffers }
  /** `during` names the message that the worker was handling. */
  | { readonly type: 'failed'; readonly message: string; readonly during: ToWorker['type'] };

export function transferablesOf(buffers: FrameBuffers): ArrayBuffer[] {
  const { position, normal, tangent, strain, cellMap } = buffers;
  const { particlePosition, particleAxis, particleVelocity, particleContact } = buffers;
  const { stainMap, filmMap, moistureMap, objectFilm } = buffers;
  return [
    position, normal, tangent, strain, cellMap, particlePosition, particleAxis, particleVelocity, particleContact,
    stainMap, filmMap, moistureMap, objectFilm,
  ].map((array) => array.buffer);
}
