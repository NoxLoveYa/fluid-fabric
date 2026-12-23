// The weave tiles of every fabric type as layers of one texture, so that a change of type binds nothing new. The
// simulation reads the same tiles as the renderer draws.

import { FABRIC_TYPES } from '../../contracts/settings';
import { WEAVE_TILE_SIZE } from '../../contracts/weave';
import type { GpuPool } from '../../gpu/kernel';

/** The data of the layers, from tiles.worker.ts. */
export function buildWeaveLayers(): Promise<readonly Uint8Array<ArrayBuffer>[]> {
  const worker = new Worker(new URL('./tiles.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<readonly Uint8Array<ArrayBuffer>[]>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Uint8Array<ArrayBuffer>[]>) => resolve(data);
    worker.onerror = (event) => reject(new Error(event.message || 'the weave worker failed'));
  }).finally(() => worker.terminate());
}

/** Layer i holds FABRIC_TYPES[i]. */
export function createWeaveLayers(pool: GpuPool, layers: readonly Uint8Array<ArrayBuffer>[]): GPUTexture {
  const { device } = pool;
  const texture = device.createTexture({
    label: 'coupling.tiles', size: [WEAVE_TILE_SIZE, WEAVE_TILE_SIZE, FABRIC_TYPES.length], format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  pool.own(() => texture.destroy());
  layers.forEach((data, layer) => {
    device.queue.writeTexture(
      { texture, origin: [0, 0, layer] }, data,
      { bytesPerRow: WEAVE_TILE_SIZE * 4 }, [WEAVE_TILE_SIZE, WEAVE_TILE_SIZE],
    );
  });
  return texture;
}
