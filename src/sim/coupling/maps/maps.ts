// The stain, film and moisture maps of one fabric on the GPU, and the film on the object. Once per tick src/sim/frame.ts records here: the particles
// leave mass (gather, transfer), the deposits are drawn into all three maps (deposit), one stripe of rows is copied,
// spread and dried (spread), and the wet weight of the fabric is read back into it (weight).

import { MAX_TICKS_PER_FRAME, TICK_RATE, type TierSpec } from '../../../contracts/quality';
import type { Settings } from '../../../contracts/settings';
import type { Vec3 } from '../../../contracts/simulation';
import { compileModule, dispatch, type GpuPool, type KernelFactory } from '../../../gpu/kernel';
import type { SharedTexture } from '../../../gpu/threeBridge';
import type { Fabric } from '../../fabric/fabric';
import type { Fluid } from '../../fluid/fluid';
import type { Wipe } from '../../fluid/params';
import { createObjectFilm } from '../objectFilm';
import objectFilmCode from '../objectFilm.wgsl?raw';
import couplingCommon from '../common.wgsl?raw';
import triangleCode from '../triangles.wgsl?raw';
import common from './common.wgsl?raw';
import depositCode from './deposit.wgsl?raw';
import gatherCode from './gather.wgsl?raw';
import { MAPS_BYTES, STRIPES, writeMaps } from './params';
import records from './records.wgsl?raw';
import shrinkCode from './shrink.wgsl?raw';
import spreadCode from './spread.wgsl?raw';
import transferCode from './transfer.wgsl?raw';
import unevenCode from './uneven.wgsl?raw';
import weightCode from './weight.wgsl?raw';

const FORMATS = ['rgba16float', 'rgba16float', 'rg16float'] as const;
/** Four copies of a quad, for the edges that wrap. */
const DISC_VERTICES = 24;
/** The wet weight of the fabric changes slowly. */
const WEIGH_TICKS = 4;

export interface MapsModules {
  readonly gather: GPUShaderModule;
  readonly transfer: GPUShaderModule;
  readonly weight: GPUShaderModule;
  readonly shrink: GPUShaderModule;
  readonly objectFilm: GPUShaderModule;
  readonly deposit: GPURenderPipeline;
  readonly keep: GPURenderPipeline;
  readonly spread: GPURenderPipeline;
  readonly erase: GPURenderPipeline;
}

export async function compileMaps(device: GPUDevice): Promise<MapsModules> {
  const [gather, transfer, deposit, spread, weight, shrink, objectFilm] = await Promise.all([
    compileModule(device, 'maps.gather', couplingCommon + triangleCode + common + records + gatherCode),
    compileModule(device, 'maps.transfer', common + records + unevenCode + transferCode),
    compileModule(device, 'maps.deposit', common + records + depositCode),
    compileModule(device, 'maps.spread', common + spreadCode),
    compileModule(device, 'maps.weight', common + weightCode),
    compileModule(device, 'maps.shrink', shrinkCode),
    compileModule(device, 'maps.objectFilm', common + objectFilmCode),
  ]);
  const pipeline = (
    module: GPUShaderModule, vertex: string, fragment: string, blend?: GPUBlendComponent,
  ) => device.createRenderPipelineAsync({
    label: `${module.label}/${fragment}`,
    layout: 'auto',
    vertex: { module, entryPoint: vertex },
    fragment: {
      module, entryPoint: fragment,
      targets: FORMATS.map((format) => ({ format, ...(blend && { blend: { color: blend, alpha: blend } }) })),
    },
  });
  const [discs, keep, whole, erase] = await Promise.all([
    pipeline(deposit, 'disc', 'leave', { srcFactor: 'one', dstFactor: 'one' }),
    pipeline(spread, 'whole', 'keep'),
    pipeline(spread, 'whole', 'spread'),
    pipeline(spread, 'whole', 'erase', { srcFactor: 'zero', dstFactor: 'src' }),
  ]);
  return { gather, transfer, weight, shrink, objectFilm, deposit: discs, keep, spread: whole, erase };
}

export interface MapsContext {
  readonly pool: GpuPool;
  readonly factory: KernelFactory;
  readonly modules: MapsModules;
  readonly tier: TierSpec;
}

/** What the maps read of the contact of the fluid with the fabric. */
export interface Contacts {
  readonly params: GPUBuffer;
  readonly contact: GPUBuffer;
  readonly vertices: GPUBuffer;
}

export interface MapsFrame {
  readonly ticks: number;
  readonly timeScale: number;
  readonly gravity: Vec3;
  readonly settings: Readonly<Settings>;
  readonly wipe: Wipe | null;
}

export interface MapPasses {
  compute(): GPUComputePassEncoder;
  render(descriptor: GPURenderPassDescriptor): GPURenderPassEncoder;
}

export interface Maps {
  /** The film on the object. */
  readonly objectFilm: SharedTexture;
  /** The uniforms of the ticks of a frame. Before its encoder is submitted. */
  plan(frame: MapsFrame): void;
  /** After the substeps of a tick. `slots` are the particle slots of the last one, 0 without particles. */
  record(encoder: GPUCommandEncoder, tick: number, slots: number, passes: MapPasses): void;
  /** Makes the drawn particles as small as the mass that they have left. After the outputs of the fluid. */
  shrink(pass: GPUComputePassEncoder, slots: number): void;
  /** Removes every stain, and all that is wet. */
  clear(): void;
  destroy(): void;
}

export async function createMaps(context: MapsContext, fabric: Fabric, fluid: Fluid, contacts: Contacts): Promise<Maps> {
  const { factory, modules, tier } = context;
  const pool = context.pool.scope();
  const { device } = pool;
  const { capacity, buffers: f } = fluid;
  const grid = fabric.outputs;
  const [width, height] = [grid.cells[0] * tier.texelsPerCell, grid.cells[1] * tier.texelsPerCell];

  const uniform = pool.buffer('maps.params', MAPS_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const steps = pool.buffer(
    'maps.steps', MAX_TICKS_PER_FRAME * MAPS_BYTES, GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  );
  const data = new ArrayBuffer(MAX_TICKS_PER_FRAME * MAPS_BYTES);
  const particleRecords = pool.buffer('maps.records', capacity * 32);
  const deposits = pool.buffer('maps.deposits', capacity * 32);
  const args = pool.buffer(
    'maps.args', new Uint32Array([DISC_VERTICES, 0, 0, 0]),
    GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
  );

  const live = [fabric.textures.stainMap, fabric.textures.filmMap, fabric.textures.moistureMap];
  const copies = FORMATS.map((format, i) => {
    const texture = device.createTexture({
      label: `maps.copy${i}`, format, size: [width, height],
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    pool.own(() => texture.destroy());
    return texture;
  });
  const views = live.map((texture) => texture.createView());
  const copyViews = copies.map((texture) => texture.createView());
  const sampler = device.createSampler({
    magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat',
    addressModeV: grid.closedV ? 'repeat' : 'clamp-to-edge',
  });

  const p = { buffer: uniform };
  const position = { buffer: fabric.state.position };
  const cells = { buffer: f.cells };
  const predicted = { buffer: f.predicted };
  const sortedSlot = { buffer: f.sortedSlot };

  const [gather, transfer, weigh, shrink, onObject] = await Promise.all([
    factory.create(modules.gather, 'gather', {
      0: { buffer: contacts.params }, 1: position, 3: { buffer: contacts.vertices }, 7: { buffer: contacts.contact },
      9: cells, 10: predicted, 12: sortedSlot, 20: p, 21: { buffer: particleRecords },
    }),
    factory.create(modules.transfer, 'transfer', {
      1: { buffer: f.position }, 2: { buffer: f.velocity }, 3: { buffer: f.flags }, 20: p,
      21: { buffer: particleRecords }, 22: { buffer: deposits }, 23: { buffer: args },
    }),
    factory.create(modules.weight, 'weigh', {
      2: { buffer: fabric.state.previous }, 11: views[1]!, 12: views[2]!, 13: sampler, 20: p,
    }),
    factory.create(modules.shrink, 'shrink', {
      1: { buffer: f.position }, 9: cells, 10: predicted, 12: sortedSlot, 22: { buffer: f.outPosition },
    }),
    createObjectFilm(pool, factory, modules.objectFilm, uniform, fluid, tier.sdfResolution),
  ]);

  const group = (pipeline: GPURenderPipeline, bindings: Record<number, GPUBindingResource>) => device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: Object.entries(bindings).map(([binding, resource]) => ({ binding: Number(binding), resource })),
  });
  const textures = (of: GPUTextureView[]) => ({ 10: of[0]!, 11: of[1]!, 12: of[2]! });
  const depositGroup = group(modules.deposit, { 20: p, 21: { buffer: deposits } });
  const keepGroup = group(modules.keep, textures(views));
  const spreadGroup = group(modules.spread, { 1: position, 20: p, ...textures(copyViews) });
  const eraseGroup = group(modules.erase, { 1: position, 20: p });

  const into = (targets: GPUTextureView[], loadOp: GPULoadOp = 'load'): GPURenderPassDescriptor => ({
    label: 'maps',
    colorAttachments: targets.map((view) => ({ view, loadOp, storeOp: 'store', clearValue: [0, 0, 0, 0] })),
  });

  /** Full width, rows from `from` to `to`; past an edge they go on at the other one if the rows close. */
  const rows = (pass: GPURenderPassEncoder, from: number, to: number) => {
    const draw = (first: number, end: number) => {
      if (end <= first) return;
      pass.setScissorRect(0, first, width, end - first);
      pass.draw(3);
    };
    draw(Math.max(0, from), Math.min(height, to));
    if (!grid.closedV) return;
    if (from < 0) draw(height + from, height);
    if (to > height) draw(0, to - height);
  };

  const planned: boolean[] = [];
  let ticksDone = 0;
  /** Nothing has been wet since the start: there is nothing to do. */
  let used = false;

  return {
    objectFilm: onObject.film,

    plan({ ticks, timeScale, gravity, settings, wipe }) {
      planned.length = 0;
      for (let i = 0; i < ticks; i++) {
        writeMaps(data, i * MAPS_BYTES, grid, tier, settings, {
          dt: timeScale / TICK_RATE, gravity, slots: capacity, tick: ticksDone + i, wipe,
        });
        planned.push(wipe !== null);
      }
      if (ticks > 0) device.queue.writeBuffer(steps, 0, data, 0, ticks * MAPS_BYTES);
    },

    record(encoder, tick, slots, passes) {
      const number = ticksDone++;
      used ||= slots > 0;
      if (!used) return;
      encoder.copyBufferToBuffer(steps, tick * MAPS_BYTES, uniform, 0, MAPS_BYTES);
      if (slots > 0) encoder.clearBuffer(args, 4, 4);
      const before = passes.compute();
      if (slots > 0) {
        dispatch(before, gather, Math.ceil(slots / 64));
        dispatch(before, transfer, Math.ceil(slots / 64));
      }
      onObject.record(before, slots, planned[tick]!);
      before.end();
      if (slots > 0) {
        const discs = passes.render(into(views));
        discs.setPipeline(modules.deposit);
        discs.setBindGroup(0, depositGroup);
        discs.drawIndirect(args, 0);
        discs.end();
      }

      const stripe = number % STRIPES;
      const first = Math.floor((stripe * height) / STRIPES);
      const end = Math.floor(((stripe + 1) * height) / STRIPES);
      const full = (pipeline: GPURenderPipeline, bindings: GPUBindGroup, targets: GPUTextureView[], from: number, to: number) => {
        const pass = passes.render(into(targets));
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindings);
        rows(pass, from, to);
        pass.end();
      };
      // One row on each side of the stripe for the neighbours.
      full(modules.keep, keepGroup, copyViews, first - 1, end + 1);
      full(modules.spread, spreadGroup, views, first, end);
      if (planned[tick]) full(modules.erase, eraseGroup, views, 0, height);

      if (number % WEIGH_TICKS === 0) {
        const compute = passes.compute();
        dispatch(compute, weigh, Math.ceil(fabric.vertices / 64));
        compute.end();
      }
    },

    shrink(pass, slots) {
      dispatch(pass, shrink, Math.ceil(slots / 64));
    },

    clear() {
      used = false;
      onObject.clear();
      const encoder = device.createCommandEncoder();
      encoder.beginRenderPass(into(views, 'clear')).end();
      encoder.copyBufferToBuffer(steps, 0, uniform, 0, MAPS_BYTES);
      const pass = encoder.beginComputePass();
      dispatch(pass, weigh, Math.ceil(fabric.vertices / 64));
      pass.end();
      device.queue.submit([encoder.finish()]);
    },

    destroy: () => pool.destroy(),
  };
}
