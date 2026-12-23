// The distance field of the object on the GPU: its gradient and distance per voxel. The fabric, the fluid and the film on
// the object all sample this one copy (16.8 MB on High). The simulation owns it and destroys it with its object.

import type { DistanceField } from '../geometry/distanceField';
import type { GpuPool } from '../gpu/kernel';

export interface FieldTexture {
  readonly view: GPUTextureView;
  readonly sampler: GPUSampler;
  destroy(): void;
}

/** `pool` becomes the owner of the texture, so it is a scope of its own. */
export function createFieldTexture(pool: GpuPool, field: DistanceField): FieldTexture {
  const { device } = pool;
  const size = [field.resolution, field.resolution, field.resolution];
  const texture = device.createTexture({
    label: 'objectSdf', size, dimension: '3d', format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  pool.own(() => texture.destroy());
  device.queue.writeTexture(
    { texture }, new Float16Array(field.data), { bytesPerRow: field.resolution * 8, rowsPerImage: field.resolution }, size,
  );
  return {
    view: texture.createView(),
    sampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
    destroy: () => pool.destroy(),
  };
}
