// What a simulation needs from an object before it can start, built in a worker.

import type { ObjectMeshData } from '../contracts/geometry';
import { askWorker } from './askWorker';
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
export async function buildRestState(request: RestStateRequest): Promise<RestState> {
  const worker = new Worker(new URL('./sdf.worker.ts', import.meta.url), { type: 'module' });
  const reply = await askWorker<RestStateReply>(worker, request);
  if ('state' in reply) return reply.state;
  throw new Error(reply.error);
}
