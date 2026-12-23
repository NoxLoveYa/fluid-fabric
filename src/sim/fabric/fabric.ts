// The fabric of one object on the GPU: its buffers, the solver kernels and the outputs. A new object makes a new one.

import type { WebGPURenderer } from 'three/webgpu';
import type { TierSpec } from '../../contracts/quality';
import { compileModule, dispatch, type GpuPool, type Kernel, type KernelFactory } from '../../gpu/kernel';
import type { DistanceField } from '../../geometry/distanceField';
import type { FabricGrid } from '../../geometry/fabricGrid';
import type { RestState } from '../../geometry/restState';
import { createFabricResources, type FabricResources } from './outputs';
import { PARAMS_BYTES, writeParams, type Step, type ToolUniform } from './params';
import { createPicker, type Picker } from './picking';
import { COUNT_BYTES } from './tearing/tearing';
import outputCode from './shaders/output.wgsl?raw';
import paramsCode from './shaders/params.wgsl?raw';
import pickCode from './shaders/pick.wgsl?raw';
import solverCode from './shaders/solver.wgsl?raw';

export interface FabricModules {
  readonly solver: GPUShaderModule;
  readonly output: GPUShaderModule;
  readonly pick: GPUShaderModule;
}

export async function compileFabricModules(device: GPUDevice): Promise<FabricModules> {
  const [solver, output, pick] = await Promise.all([
    compileModule(device, 'fabricSolver', paramsCode + solverCode),
    compileModule(device, 'fabricOutput', paramsCode + outputCode),
    compileModule(device, 'fabricPick', paramsCode + pickCode),
  ]);
  return { solver, output, pick };
}

export interface FabricContext {
  readonly renderer: WebGPURenderer;
  readonly pool: GpuPool;
  readonly factory: KernelFactory;
  readonly modules: FabricModules;
  readonly tier: TierSpec;
}

export interface Fabric extends FabricResources {
  readonly grid: FabricGrid;
  readonly field: DistanceField;
  /** Simulation vertices and triangle cells. */
  readonly vertices: number;
  readonly state: {
    readonly position: GPUBuffer; readonly previous: GPUBuffer; readonly anchor: GPUBuffer; readonly rest: GPUBuffer;
    /** One counter of vertices that the guard against NaN has put back. */
    readonly bad: GPUBuffer;
    /** What the fluid does to each vertex (src/sim/coupling/impulse.wgsl); integrate takes it. */
    readonly impulse: GPUBuffer;
    /** fabricState: what is torn (tearing/). */
    readonly torn: GPUBuffer;
    /** The Params uniform of the kernels. */
    readonly params: GPUBuffer;
    /** What tearing counts (tearing/shaders/grid.wgsl). */
    readonly tearCounts: GPUBuffer;
  };
  /** The distance field of the object. */
  readonly sdf: { readonly view: GPUTextureView; readonly sampler: GPUSampler };
  readonly picker: Picker;
  writeStep(step: Step, tools: readonly ToolUniform[]): void;
  /** Inner steps of one substep. */
  substep(pass: GPUComputePassEncoder, iterations: number): void;
  rescale(pass: GPUComputePassEncoder): void;
  /** Makes the present shape the rest place. */
  adopt(pass: GPUComputePassEncoder): void;
  /** Puts every vertex back to its rest place, without velocity. */
  restore(pass: GPUComputePassEncoder): void;
  writeOutputs(pass: GPUComputePassEncoder): void;
  destroy(): void;
}

export async function createFabric(context: FabricContext, { field, grid }: RestState): Promise<Fabric> {
  const { renderer, factory, modules, tier } = context;
  const pool = context.pool.scope();
  const { device } = pool;
  const { cells, rows, closedV, positions, rest } = grid;
  const vertices = cells[0] * rows;

  const start = new Float32Array(vertices * 4);
  const anchored = new Float32Array(vertices * 4);
  for (let v = 0; v < vertices; v++) {
    const row = Math.floor(v / cells[0]);
    const share = !closedV && (row === 0 || row === rows - 1) ? 0 : 1;
    start.set([positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!, share], v * 4);
    anchored.set([positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!, share], v * 4);
  }
  const uniform = (label: string, content: number | Uint32Array<ArrayBuffer>) =>
    pool.buffer(label, content, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const params = uniform('fabricParams', PARAMS_BYTES);
  const state = {
    params,
    torn: pool.buffer('fabricState', vertices * 4),
    position: pool.buffer('fabricPosition', start),
    previous: pool.buffer('fabricPrevious', new Float32Array(start.map((value, i) => (i % 4 === 3 ? 0 : value)))),
    anchor: pool.buffer('fabricAnchor', anchored),
    rest: pool.buffer('fabricRest', rest),
    bad: pool.buffer('fabricBad', 4),
    impulse: pool.buffer('fabricImpulse', vertices * 16),
    tearCounts: pool.buffer('tearCounts', COUNT_BYTES),
  };
  const sdf = device.createTexture({
    label: 'objectSdf', size: [field.resolution, field.resolution, field.resolution], dimension: '3d', format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  pool.own(() => sdf.destroy());
  device.queue.writeTexture(
    { texture: sdf }, new Float16Array(field.data), { bytesPerRow: field.resolution * 8, rowsPerImage: field.resolution },
    [field.resolution, field.resolution, field.resolution],
  );
  const sdfView = sdf.createView();
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  const resources = createFabricResources(renderer, pool, grid, tier.texelsPerCell);

  const p = { buffer: params };
  const position = { buffer: state.position };
  const previous = { buffer: state.previous };
  const anchor = { buffer: state.anchor };
  const solver = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(modules.solver, entry, bindings);

  const impulse = { buffer: state.impulse };
  const torn = { buffer: state.torn };
  const integrate = await solver('integrate', {
    0: p, 1: position, 2: previous, 3: anchor, 5: { buffer: state.bad }, 9: impulse, 10: torn,
    11: { buffer: state.tearCounts },
  });
  const solve: Kernel[] = [];
  for (let family = 0; family < 6; family++) {
    for (let colour = 0; colour < 2; colour++) {
      const batch = uniform(`batch${family}.${colour}`, new Uint32Array([family, colour, 0, 0]));
      solve.push(await solver('solve', { 0: p, 1: position, 4: { buffer: state.rest }, 6: { buffer: batch }, 10: torn }));
    }
  }
  const collide = await solver('collide', {
    0: p, 1: position, 2: previous, 3: anchor, 7: sdfView, 8: sampler, 9: impulse, 10: torn,
  });
  const rescale = await solver('rescale', { 0: p, 1: position, 2: previous });
  const adopt = await solver('adopt', { 0: p, 1: position, 2: previous, 3: anchor });
  const restore = await solver('restore', { 0: p, 1: position, 2: previous, 3: anchor });
  const output = await factory.create(modules.output, 'renderVertices', {
    0: p, 1: position, 2: { buffer: state.rest }, 3: { buffer: resources.buffers.position },
    4: { buffer: resources.buffers.normal }, 5: { buffer: resources.buffers.tangent }, 6: { buffer: resources.buffers.strain },
    7: torn, 8: resources.textures.cellMap.createView(),
  });
  const picker = await createPicker(context.factory, modules.pick, pool, state, cells);

  const groups = Math.ceil(vertices / 64);
  const all = (pass: GPUComputePassEncoder, kernel: Kernel) => dispatch(pass, kernel, groups);

  return {
    ...resources,
    grid,
    field,
    vertices,
    state,
    sdf: { view: sdfView, sampler },
    picker,
    writeStep: (step, tools) => writeParams(device, params, grid, step, tools),
    substep(pass, iterations) {
      for (let i = 0; i < iterations; i++) {
        all(pass, integrate);
        for (const kernel of solve) all(pass, kernel);
        all(pass, collide);
      }
    },
    rescale: (pass) => all(pass, rescale),
    adopt: (pass) => all(pass, adopt),
    restore: (pass) => all(pass, restore),
    writeOutputs: (pass) => dispatch(pass, output, Math.ceil(resources.outputs.vertexCount / 64)),
    destroy: () => pool.destroy(),
  };
}
