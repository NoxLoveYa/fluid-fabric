// Contact between the fluid and the fabric of one object on the GPU: its buffers, kernels and the stages of a substep,
// which src/sim/frame.ts puts between the stages of the fluid and the fabric.

import type { TierSpec } from '../../contracts/quality';
import type { Settings } from '../../contracts/settings';
import { compileModule, dispatch, type GpuPool, type Kernel, type KernelFactory } from '../../gpu/kernel';
import type { Fabric } from '../fabric/fabric';
import type { Fluid, FluidModules } from '../fluid/fluid';
import { PARTICLE_CELLS } from '../fluid/resources';
import common from './common.wgsl?raw';
import contactCode from './contact.wgsl?raw';
import impulseCode from './impulse.wgsl?raw';
import openingCode from './openings.wgsl?raw';
import type { Contacts } from './maps/maps';
import { buildWeaveLayers, createWeaveLayers } from './openings';
import { COUPLING_BYTES, writeCoupling } from './params';
import triangleCode from './triangles.wgsl?raw';
import vertexCode from './vertices.wgsl?raw';

/** What all objects share. */
export interface CouplingModules {
  readonly vertices: GPUShaderModule;
  readonly contact: GPUShaderModule;
  /** The prefix sum of the fluid, whose table of cells the vertex hash has the size of. */
  readonly scan: GPUShaderModule;
  readonly tiles: GPUTexture;
}

export async function compileCoupling(pool: GpuPool, fluid: Promise<FluidModules>): Promise<CouplingModules> {
  const [vertices, contact, { scan }, layers] = await Promise.all([
    compileModule(pool.device, 'coupling.vertices', common + vertexCode),
    compileModule(pool.device, 'coupling.contact', common + triangleCode + openingCode + impulseCode + contactCode),
    fluid,
    buildWeaveLayers(),
  ]);
  return { vertices, contact, scan, tiles: createWeaveLayers(pool, layers) };
}

export interface CouplingContext {
  readonly pool: GpuPool;
  readonly factory: KernelFactory;
  readonly modules: CouplingModules;
  readonly tier: TierSpec;
}

export interface Coupling {
  /** The settings and step lengths of the frame. Before its encoder is submitted. */
  plan(settings: Readonly<Settings>, dt: number, inner: number): void;
  /** Before the passes of a substep that has particles. */
  begin(encoder: GPUCommandEncoder): void;
  /** Hashes the fabric and records the side of every particle. After the sort, before the fabric moves. */
  start(pass: GPUComputePassEncoder): void;
  /** Finds every contact again on the moved fabric. */
  find(pass: GPUComputePassEncoder): void;
  /** Pushes particles and fabric apart, after each correction of the fluid and its contact with the object. */
  contact(pass: GPUComputePassEncoder): void;
  /** Between the velocity of the fluid and its finalize. */
  friction(pass: GPUComputePassEncoder): void;
  /** What the maps read: the uniforms, the contacts of the particles and the normals of the fabric. */
  readonly maps: Contacts;
  destroy(): void;
}

export async function createCoupling(context: CouplingContext, fabric: Fabric, fluid: Fluid): Promise<Coupling> {
  const { factory, modules, tier } = context;
  const pool = context.pool.scope();
  const { device } = pool;
  const { vertices } = fabric;
  const { capacity, buffers: f } = fluid;

  const params = pool.buffer('coupling.params', COUPLING_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const vertexCell = pool.buffer('coupling.vertexCell', PARTICLE_CELLS * 4);
  const buffer = (name: string, content: number | Uint32Array<ArrayBuffer>) => ({ buffer: pool.buffer(`coupling.${name}`, content) });

  const p = { buffer: params };
  const position = { buffer: fabric.state.position };
  const previous = { buffer: fabric.state.previous };
  const rest = { buffer: fabric.state.rest };
  const impulse = { buffer: fabric.state.impulse };
  const data = buffer('vertices', vertices * 32);
  const cells = { buffer: vertexCell };
  const sums = buffer('sums', (512 + 2) * 4);
  const sorted = buffer('vertexSorted', vertices * 4);
  const contact = buffer('contact', capacity * 16);
  const nearest = buffer('slotNearest', new Uint32Array(capacity).fill(0xffffffff));
  const particleCells = { buffer: f.cells };
  const predicted = { buffer: f.predicted };
  const sortedPosition = { buffer: f.sortedPosition };
  const sortedSlot = { buffer: f.sortedSlot };
  const sortedVelocity = { buffer: f.sortedVelocity };
  const velocity = { buffer: f.velocity };
  const tiles = modules.tiles.createView();
  const sampler = device.createSampler({
    magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat',
  });

  const ofVertices = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(modules.vertices, entry, bindings);
  const ofContact = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(modules.contact, entry, bindings);
  const [count, scatter, describe, scanBlocks, scanSums, addSums, locate, assignSide, findContact, applyContact, friction] =
    await Promise.all([
      ofVertices('countVertices', { 0: p, 1: position, 5: cells }),
      ofVertices('scatterVertices', { 0: p, 1: position, 5: cells, 6: sorted }),
      ofVertices('describeVertices', { 0: p, 1: position, 2: previous, 3: data, 7: { buffer: fabric.state.torn } }),
      factory.create(modules.scan, 'scanBlocks', { 0: cells, 1: sums }),
      factory.create(modules.scan, 'scanSums', { 1: sums }),
      factory.create(modules.scan, 'addSums', { 0: cells, 1: sums }),
      ofContact('locate', {
        0: p, 1: position, 5: cells, 6: sorted, 7: contact, 8: nearest, 9: particleCells, 11: sortedPosition, 12: sortedSlot,
      }),
      ofContact('assignSide', { 0: p, 1: position, 3: data, 7: contact, 9: particleCells, 10: predicted, 11: sortedPosition }),
      ofContact('findContact', { 0: p, 1: position, 7: contact, 8: nearest, 9: particleCells, 10: predicted, 12: sortedSlot }),
      ofContact('applyContact', {
        0: p, 1: position, 3: data, 4: rest, 7: contact, 9: particleCells, 10: predicted, 11: sortedPosition, 15: impulse,
        16: tiles, 17: sampler,
      }),
      ofContact('friction', {
        0: p, 3: data, 7: contact, 9: particleCells, 10: predicted, 12: sortedSlot, 13: sortedVelocity, 14: velocity, 15: impulse,
      }),
    ]);

  const overVertices = (pass: GPUComputePassEncoder, kernel: Kernel) => dispatch(pass, kernel, Math.ceil(vertices / 64));
  const overParticles = (pass: GPUComputePassEncoder, kernel: Kernel) => dispatch(pass, kernel, Math.ceil(fluid.slots / 64));

  return {
    plan(settings, dt, inner) {
      device.queue.writeBuffer(params, 0, writeCoupling(fabric.grid, tier, settings, dt, inner));
    },
    begin: (encoder) => encoder.clearBuffer(vertexCell),
    start(pass) {
      overVertices(pass, describe);
      overVertices(pass, count);
      dispatch(pass, scanBlocks, PARTICLE_CELLS / 256);
      dispatch(pass, scanSums, Math.ceil(PARTICLE_CELLS / 65536));
      dispatch(pass, addSums, PARTICLE_CELLS / 256);
      overVertices(pass, scatter);
      overParticles(pass, locate);
      overParticles(pass, assignSide);
    },
    find(pass) {
      overVertices(pass, describe);
      overParticles(pass, findContact);
    },
    contact: (pass) => overParticles(pass, applyContact),
    friction: (pass) => overParticles(pass, friction),
    maps: { params, contact: contact.buffer, vertices: data.buffer },
    destroy: () => pool.destroy(),
  };
}
