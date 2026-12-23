// The fluid on top of the image of object and fabric: thickness, depth, the narrow-range filter and
// shading. The scene depth hides fluid that is behind the object or the fabric.

import { compileModule } from '../gpu/kernel';
import { FLUIDS } from '../sim/fluidParams';
import type { Simulation } from '../sim/simulation';
import composite from '../wgsl/composite.wgsl?raw';
import surface from '../wgsl/surface.wgsl?raw';
import type { Camera } from './camera';
import { createNarrowRangeFilter, NO_FLUID } from './narrowRange';

/** Drawing radius of a particle over the particle spacing. */
const DRAW_RADIUS = 0.8;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

export async function createFluidSurface(device: GPUDevice, format: GPUTextureFormat, width: number, height: number) {
  const [shapes, shading] = await Promise.all([
    compileModule(device, 'surface', surface),
    compileModule(device, 'composite', composite),
  ]);
  const target = (textureFormat: GPUTextureFormat, usage: number) =>
    device.createTexture({ size: [width, height], format: textureFormat, usage: usage | GPUTextureUsage.RENDER_ATTACHMENT });
  const depth = target('r32float', GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC);
  const thickness = target('r16float', GPUTextureUsage.TEXTURE_BINDING);
  const view = device.createBuffer({ size: 160, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one' };
  const shape = (kind: 'ellipsoid' | 'capsule', pass: 'Depth' | 'Thickness') =>
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shapes, entryPoint: `${kind}Vertex` },
      fragment: {
        module: shapes,
        entryPoint: `${kind}${pass}`,
        targets: [pass === 'Depth' ? { format: 'r32float' } : { format: 'r16float', blend: { color: add, alpha: add } }],
      },
      depthStencil: { format: 'depth32float', depthWriteEnabled: pass === 'Depth', depthCompare: 'less' },
    });
  const pipelines = {
    ellipsoidThickness: shape('ellipsoid', 'Thickness'),
    capsuleThickness: shape('capsule', 'Thickness'),
    ellipsoidDepth: shape('ellipsoid', 'Depth'),
    capsuleDepth: shape('capsule', 'Depth'),
  };
  const compose = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: shading, entryPoint: 'fullScreen' },
    fragment: { module: shading, entryPoint: 'compose', targets: [{ format }] },
  });
  const filter = await createNarrowRangeFilter(device, depth);

  const bind = (pipeline: GPURenderPipeline, resources: Record<number, GPUBindingResource>) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(resources).map(([binding, resource]) => ({ binding: Number(binding), resource })),
    });

  return {
    depth,
    /** Draws `scene` with the fluid of `sim` into `output`. `sceneDepth` is the depth of that scene. */
    render(sim: Simulation, camera: Camera, matrix: Float32Array, axesOf: { right: number[]; up: number[]; forward: number[] },
      scene: GPUTexture, sceneDepth: GPUTexture, output: GPUTextureView): void {
      const { spacing } = sim.params;
      const radius = DRAW_RADIUS * spacing;
      const tan = Math.tan((camera.fov * Math.PI) / 360);
      const fluid = FLUIDS[sim.config.fluid ?? 'ink'];
      const data = new Float32Array(40);
      data.set(matrix, 0);
      data.set([...camera.eye, radius], 16);
      data.set([...axesOf.right, (tan * width) / height], 20);
      data.set([...axesOf.up, tan], 24);
      data.set([...axesOf.forward, spacing], 28);
      data.set([...rgb(fluid.color), fluid.transparency], 32);
      data.set([fluid.gloss, width, height, 0], 36);
      device.queue.writeBuffer(view, 0, data);

      const buffers = {
        0: { buffer: view }, 1: { buffer: sim.buffers.slotPosition }, 2: { buffer: sim.buffers.axes }, 3: { buffer: sim.buffers.springs },
      };
      const encoder = device.createCommandEncoder();
      const draw = (pass: GPURenderPassEncoder, kind: 'Depth' | 'Thickness') => {
        if (sim.slotCount === 0) return;
        const ellipsoid = pipelines[`ellipsoid${kind}`];
        pass.setPipeline(ellipsoid);
        pass.setBindGroup(0, bind(ellipsoid, { 0: buffers[0], 1: buffers[1], 2: buffers[2] }));
        pass.draw(6, sim.slotCount);
        if (!sim.params.springs) return;
        const capsule = pipelines[`capsule${kind}`];
        pass.setPipeline(capsule);
        pass.setBindGroup(0, bind(capsule, { 0: buffers[0], 1: buffers[1], 3: buffers[3] }));
        pass.draw(6, sim.slotCount * 8);
      };
      // Thickness first: the depth pass writes into the scene depth.
      const thick = encoder.beginRenderPass({
        colorAttachments: [{ view: thickness.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: sceneDepth.createView(), depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      draw(thick, 'Thickness');
      thick.end();
      const near = encoder.beginRenderPass({
        colorAttachments: [{ view: depth.createView(), clearValue: [NO_FLUID, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: sceneDepth.createView(), depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      draw(near, 'Depth');
      near.end();
      filter.encode(encoder, radius, height / (2 * tan));
      const final = encoder.beginRenderPass({
        colorAttachments: [{ view: output, loadOp: 'clear', storeOp: 'store' }],
      });
      final.setPipeline(compose);
      final.setBindGroup(0, bind(compose, {
        0: { buffer: view }, 1: scene.createView(), 2: sampler, 3: depth.createView(), 4: thickness.createView(),
      }));
      final.draw(3);
      final.end();
      device.queue.submit([encoder.finish()]);
    },
  };
}
