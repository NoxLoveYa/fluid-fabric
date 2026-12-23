// Narrow-range depth filter (Truong and Yuksel 2018), separable. Self-contained: it needs only this
// file and wgsl/narrowRange.wgsl, so that the app can take both over.

import shader from '../wgsl/narrowRange.wgsl?raw';

/** Value that the depth texture holds where there is no fluid. */
export const NO_FLUID = 1e6;

/**
 * `depth` is an r32float texture of view distances. The filtered depth ends up in `depth` again.
 * A pair of passes along x and y covers the whole kernel, a second one smooths every pixel.
 */
export async function createNarrowRangeFilter(device: GPUDevice, depth: GPUTexture) {
  const module = device.createShaderModule({ label: 'narrowRange', code: shader });
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'filterDepth' } });
  const { width, height } = depth;
  const other = device.createTexture({
    size: [width, height], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
  });
  const passes = [0, 1].flatMap((fine) => [[depth, other, 1, 0], [other, depth, 0, 1]].map(([from, to, x, y]) => {
    const uniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(uniform, 16, new Int32Array([x as number, y as number]));
    return {
      fine,
      uniform,
      group: device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 1, resource: (from as GPUTexture).createView() },
          { binding: 2, resource: (to as GPUTexture).createView() },
        ],
      }),
    };
  }));

  return {
    /** `radius` of a particle in world units; `pixelsPerUnit` covered at distance 1. */
    encode(encoder: GPUCommandEncoder, radius: number, pixelsPerUnit: number): void {
      for (const { uniform, fine } of passes) device.queue.writeBuffer(uniform, 0, new Float32Array([radius, pixelsPerUnit, NO_FLUID, fine]));
      const pass = encoder.beginComputePass({ label: 'narrowRange' });
      pass.setPipeline(pipeline);
      for (const { group } of passes) {
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
      }
      pass.end();
    },
  };
}
