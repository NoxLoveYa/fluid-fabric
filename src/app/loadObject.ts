// The only place, with createSimulation.ts, where the front end reaches into the simulation side.

import type { BuildObject, ModelPlacement, ObjectMeshData } from '../contracts/geometry';
import type { FabricType } from '../contracts/settings';
import type { WeaveTile } from '../contracts/weave';

/** Rejects when the object cannot be built. The geometry code is loaded on first use. */
export const loadObject: BuildObject = async (source, signal) => (await import('../geometry')).buildObject(source, signal);

/** A model that is already read, put as the user wants it. Fast enough for a preview. */
export const placeObject = async (mesh: ObjectMeshData, placement: ModelPlacement): Promise<ObjectMeshData> =>
  (await import('../geometry/upload/placement')).placeModel(mesh, placement);

const tiles = new Map<FabricType, WeaveTile>();

/** Rejects when the weave cannot be built. Every tile is generated once. */
export async function loadWeaveTile(type: FabricType): Promise<WeaveTile> {
  const tile = tiles.get(type) ?? (await import('../geometry/weaveTile')).buildWeaveTile(type);
  tiles.set(type, tile);
  return tile;
}
