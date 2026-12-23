// What a simulation needs from an object before it can start, built in a worker.

import type { ObjectMeshData } from '../contracts/geometry';
import type { DistanceField } from './distanceField';
import type { FabricGrid } from './fabricGrid';

export interface RestStateRequest {
  readonly object: ObjectMeshData;
  /** Fabric cells [around, along] and voxels on each axis of the field, from the quality tier. */
  readonly cells: readonly [number, number];
  readonly resolution: number;
}

export interface RestState {
  readonly field: DistanceField;
  readonly grid: FabricGrid;
  readonly milliseconds: { readonly field: number; readonly grid: number };
}

export type RestStateReply = { readonly state: RestState } | { readonly error: string };

/** The object is copied, so the caller keeps using it. */
export function buildRestState(request: RestStateRequest): Promise<RestState> {
  const worker = new Worker(new URL('./sdf.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<RestState>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<RestStateReply>) => {
      if ('state' in data) resolve(data.state);
      else reject(new Error(data.error));
    };
    worker.onerror = (event) => reject(new Error(event.message || 'the geometry worker failed'));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}
