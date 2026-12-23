// The weave tiles of every fabric type as layers of one texture, so that a change of type binds nothing new. The
// simulation reads the same tiles as the renderer draws.

import { FABRIC_TYPES } from '../../contracts/settings';
import { WEAVE_TILE_SIZE } from '../../contracts/weave';
import { buildWeaveTile } from '../../geometry/weaveTile';
import type { GpuPool } from '../../gpu/kernel';

/** Layer i holds FABRIC_TYPES[i]. */
export function createWeaveLayers(pool: GpuPool): GPUTexture {
  const { device } = pool;
  const texture = device.createTexture({
    label: 'coupling.tiles', size: [WEAVE_TILE_SIZE, WEAVE_TILE_SIZE, FABRIC_TYPES.length], format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  pool.own(() => texture.destroy());
  FABRIC_TYPES.forEach((type, layer) => {
    device.queue.writeTexture(
      { texture, origin: [0, 0, layer] }, new Uint8Array(buildWeaveTile(type).data),
      { bytesPerRow: WEAVE_TILE_SIZE * 4 }, [WEAVE_TILE_SIZE, WEAVE_TILE_SIZE],
    );
  });
  return texture;
}
