import { compileModule } from '../gpu/kernel';
import type { Simulation } from '../sim/simulation';
import shader from '../wgsl/render.wgsl?raw';
import { cross } from '../geometry/knot';
import { viewProjection, type Camera } from './camera';
import { createFluidSurface } from './fluidSurface';
import { knotMesh, netLines } from './meshes';

export async function createRenderer(device: GPUDevice, canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const module = await compileModule(device, 'render', shader);
  const view = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const image = (textureFormat: GPUTextureFormat) => device.createTexture({
    size: [canvas.width, canvas.height], format: textureFormat,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const color = image(format);
  const depth = image('depth32float');
  const fluid = await createFluidSurface(device, format, canvas.width, canvas.height);

  const pipeline = (vertex: string, topology: GPUPrimitiveTopology, buffers: GPUVertexBufferLayout[] = []) =>
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: vertex, buffers },
      fragment: { module, entryPoint: 'paint', targets: [{ format }] },
      primitive: { topology },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less-equal' },
    });

  const object = pipeline('objectVertex', 'triangle-list', [{
    arrayStride: 24,
    attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }],
  }]);
  const latex = pipeline('latexVertex', 'triangle-list');
  const net = pipeline('netVertex', 'line-list', [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }]);

  const vertexBuffer = (data: Float32Array<ArrayBuffer>) => {
    const buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  };
  const objectData = knotMesh();
  const objectBuffer = vertexBuffer(objectData);
  let lines: { owner: Simulation; buffer: GPUBuffer; count: number } | null = null;

  return {
    /** The filtered fluid depth of the last picture, for measurements. */
    fluidDepth: fluid.depth,
    render(sim: Simulation, camera: Camera): void {
      const { matrix, right, up } = viewProjection(camera, canvas.width / canvas.height);
      const uniform = new ArrayBuffer(112);
      const floats = new Float32Array(uniform);
      floats.set(matrix, 0);
      floats.set([...right, 0.6 * sim.params.spacing], 16);
      floats.set([...up, 0], 20);
      new Uint32Array(uniform).set([sim.grid.nu, sim.grid.nv, sim.grid.wrap ? 1 : 0, 0], 24);
      device.queue.writeBuffer(view, 0, uniform);

      const group = (target: GPURenderPipeline, bindings: Record<number, GPUBuffer>) =>
        device.createBindGroup({
          layout: target.getBindGroupLayout(0),
          entries: Object.entries(bindings).map(([binding, buffer]) => ({ binding: Number(binding), resource: { buffer } })),
        });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: color.createView(),
          clearValue: [0.91, 0.9, 0.87, 1], loadOp: 'clear', storeOp: 'store',
        }],
        depthStencilAttachment: { view: depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      if (sim.config.scene === 'knot') {
        pass.setPipeline(object);
        pass.setBindGroup(0, group(object, { 0: view }));
        pass.setVertexBuffer(0, objectBuffer);
        pass.draw(objectData.length / 6);
      }
      const { position, normals, triangles } = sim.buffers;
      if (sim.config.fabric === 'latex') {
        pass.setPipeline(latex);
        pass.setBindGroup(0, group(latex, { 0: view, 1: position, 2: normals }));
        pass.setIndexBuffer(triangles, 'uint32');
        pass.drawIndexed(triangles.size / 4);
      } else {
        if (lines?.owner !== sim) {
          lines?.buffer.destroy();
          const data = netLines(sim.grid, sim.config.netSize);
          lines = { owner: sim, buffer: vertexBuffer(data), count: data.length / 2 };
        }
        pass.setPipeline(net);
        pass.setBindGroup(0, group(net, { 0: view, 1: position, 2: normals }));
        pass.setVertexBuffer(0, lines.buffer);
        pass.draw(lines.count);
      }
      pass.end();
      device.queue.submit([encoder.finish()]);
      // viewProjection gives the right and up axes; the camera looks along up cross right.
      const forward = cross(up, right);
      fluid.render(sim, camera, matrix, { right, up, forward }, color, depth, context.getCurrentTexture().createView());
    },
  };
}
