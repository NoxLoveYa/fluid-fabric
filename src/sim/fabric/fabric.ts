// The fabric of one object on the GPU: its buffers, the solver kernels and the outputs. A new object makes a new one.

import type { WebGPURenderer } from 'three/webgpu';
import type { TierSpec } from '../../contracts/quality';
import { compileModule, dispatch, type GpuPool, type Kernel, type KernelFactory } from '../../gpu/kernel';
import type { DistanceField } from '../../geometry/distanceField';
import type { FabricGrid } from '../../geometry/fabricGrid';
import type { RestState } from '../../geometry/restState';
import type { FieldTexture } from '../fieldTexture';
import { createFabricResources, type FabricResources } from './outputs';
import { PARAMS_BYTES, writeParams, type Step, type ToolUniform } from './params';
import { createPicker, type Picker } from './picking';
import { COUNT_BYTES, LADDER_ARGS_OFFSET } from './tearing/tearing';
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
  /** The distance field of the object, which the caller owns. */
  readonly sdf: FieldTexture;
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

export async function createFabric(context: FabricContext, { field, grid }: RestState, sdf: FieldTexture): Promise<Fabric> {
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
    tearCounts: pool.buffer(
      'tearCounts', COUNT_BYTES,
      GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    ),
  };
  const resources = createFabricResources(renderer, pool, grid, tier.texelsPerCell);

  const p = { buffer: params };
  const position = { buffer: state.position };
  const previous = { buffer: state.previous };
  const anchor = { buffer: state.anchor };
  const solver = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(modules.solver, entry, bindings);

  const impulse = { buffer: state.impulse };
  const torn = { buffer: state.torn };
  const [holdLadder, integrate, solve, collide, rescale, adopt, restore, output, picker] = await Promise.all([
    solver('holdLadder', { 0: p, 1: position, 2: previous, 10: torn }),
    solver('integrate', {
      0: p, 1: position, 2: previous, 3: anchor, 5: { buffer: state.bad }, 9: impulse, 10: torn,
      11: { buffer: state.tearCounts },
    }),
    // Two colours of each of six constraint families, in this order.
    Promise.all(Array.from({ length: 12 }, (_, i) => {
      const [family, colour] = [Math.floor(i / 2), i % 2];
      const batch = uniform(`batch${family}.${colour}`, new Uint32Array([family, colour, 0, 0]));
      return solver('solve', { 0: p, 1: position, 4: { buffer: state.rest }, 6: { buffer: batch }, 10: torn });
    })),
    solver('collide', { 0: p, 1: position, 2: previous, 3: anchor, 7: sdf.view, 8: sdf.sampler, 9: impulse, 10: torn }),
    solver('rescale', { 0: p, 1: position, 2: previous }),
    solver('adopt', { 0: p, 1: position, 2: previous, 3: anchor }),
    solver('restore', { 0: p, 1: position, 2: previous, 3: anchor }),
    factory.create(modules.output, 'renderVertices', {
      0: p, 1: position, 2: { buffer: state.rest }, 3: { buffer: resources.buffers.position },
      4: { buffer: resources.buffers.normal }, 5: { buffer: resources.buffers.tangent }, 6: { buffer: resources.buffers.strain },
      7: torn, 8: resources.textures.cellMap.createView(),
    }),
    createPicker(context.factory, modules.pick, pool, state, cells),
  ]);

  const groups = Math.ceil(vertices / 64);
  const all = (pass: GPUComputePassEncoder, kernel: Kernel) => dispatch(pass, kernel, groups);

  return {
    ...resources,
    grid,
    field,
    vertices,
    state,
    sdf,
    picker,
    writeStep: (step, tools) => writeParams(device, params, grid, step, tools),
    substep(pass, iterations) {
      for (let i = 0; i < iterations; i++) {
        pass.setPipeline(holdLadder.pipeline);
        pass.setBindGroup(0, holdLadder.group);
        pass.dispatchWorkgroupsIndirect(state.tearCounts, LADDER_ARGS_OFFSET);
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
