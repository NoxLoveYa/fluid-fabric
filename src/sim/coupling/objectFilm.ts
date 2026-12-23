// The film volume of the object on the GPU (objectFilm.wgsl). The maps of the fabric record it in their compute pass
// and hand it their uniforms.

import { dispatch, type GpuPool, type KernelFactory } from '../../gpu/kernel';
import { sharedTexture, type SharedTexture } from '../../gpu/threeBridge';
import type { Fluid } from '../fluid/fluid';

export interface ObjectFilm {
  readonly film: SharedTexture;
  /** `slots` are the particle slots, 0 without particles: then it only dries. `wiping` with the brush in the uniforms. */
  record(pass: GPUComputePassEncoder, slots: number, wiping: boolean): void;
  clear(): void;
}

export async function createObjectFilm(
  pool: GpuPool, factory: KernelFactory, module: GPUShaderModule, uniform: GPUBuffer, fluid: Fluid, size: number,
): Promise<ObjectFilm> {
  const { device } = pool;
  const film = sharedTexture(pool, { label: 'objectFilm', format: 'rgba8unorm', size: [size, size, size] });
  const voxels = pool.buffer('objectFilm.voxels', size ** 3 * 4);
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const view = film.gpu.createView();

  const [trace, dry, wipe] = await Promise.all([
    factory.create(module, 'trace', {
      1: { buffer: fluid.buffers.position }, 3: { buffer: fluid.buffers.flags }, 15: fluid.sdf, 16: sampler,
      20: { buffer: uniform }, 21: { buffer: voxels }, 22: view,
    }),
    factory.create(module, 'dry', { 20: { buffer: uniform }, 21: { buffer: voxels }, 22: view }),
    factory.create(module, 'wipe', { 20: { buffer: uniform }, 21: { buffer: voxels }, 22: view }),
  ]);
  const sliceVoxels = size * size * Math.ceil(size / 32);

  return {
    film,
    record(pass, slots, wiping) {
      dispatch(pass, trace, Math.ceil(slots / 64));
      if (wiping) dispatch(pass, wipe, Math.ceil(size ** 3 / 64));
      dispatch(pass, dry, Math.ceil(sliceVoxels / 64));
    },
    clear() {
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(voxels);
      device.queue.submit([encoder.finish()]);
      device.queue.writeTexture(
        { texture: film.gpu }, new Uint8Array(size ** 3 * 4), { bytesPerRow: size * 4, rowsPerImage: size }, [size, size, size],
      );
    },
  };
}
