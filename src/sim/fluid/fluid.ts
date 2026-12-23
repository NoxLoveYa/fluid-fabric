// The fluid on the GPU: its kernels and the stages of one substep, which src/sim/frame.ts puts in order. The contact
// with the object is here; the contact with the fabric (part S4) goes between the stages.

import type { WebGPURenderer } from 'three/webgpu';
import { MAX_TICKS_PER_FRAME, type TierSpec } from '../../contracts/quality';
import { FLUID_IDS, type FluidId, type Settings } from '../../contracts/settings';
import type { ReadbackSource, Vec3 } from '../../contracts/simulation';
import type { DistanceField } from '../../geometry/distanceField';
import { compileModule, dispatch, type GpuPool, type Kernel, type KernelFactory } from '../../gpu/kernel';
import { readBuffer } from '../../gpu/readback';
import { between, EMISSION_BYTES, Nozzle, SlotRing, type Stream } from './emission';
import { fluidNumbers } from './fluidParams';
import { PARAMS_BYTES, writeParams, type Blow, type Poke, type Wipe } from './params';
import { createFluidResources, PARTICLE_CELLS, TETHER_BYTES, type FluidResources } from './resources';
import common from './shaders/common.wgsl?raw';
import contactCode from './shaders/contact.wgsl?raw';
import densityCode from './shaders/density.wgsl?raw';
import emitCode from './shaders/emit.wgsl?raw';
import finalizeCode from './shaders/finalize.wgsl?raw';
import jiggleCode from './shaders/jiggle.wgsl?raw';
import outputCode from './shaders/output.wgsl?raw';
import scanCode from './shaders/scan.wgsl?raw';
import sortCode from './shaders/sort.wgsl?raw';
import springCode from './shaders/springs.wgsl?raw';
import threadCode from './shaders/threads.wgsl?raw';

const MODULES = {
  contact: common + contactCode, density: common + densityCode, emit: common + emitCode,
  finalize: common + finalizeCode, jiggle: common + jiggleCode, output: common + outputCode, scan: scanCode,
  sort: common + sortCode,
  springs: common + springCode, threads: common + threadCode,
};
export type FluidModules = Record<keyof typeof MODULES, GPUShaderModule>;

export async function compileFluidModules(device: GPUDevice): Promise<FluidModules> {
  const names = Object.keys(MODULES) as (keyof typeof MODULES)[];
  const modules = await Promise.all(names.map((name) => compileModule(device, `fluid.${name}`, MODULES[name])));
  return Object.fromEntries(names.map((name, i) => [name, modules[i]!])) as FluidModules;
}

export interface FluidContext {
  readonly renderer: WebGPURenderer;
  readonly pool: GpuPool;
  readonly factory: KernelFactory;
  readonly modules: FluidModules;
  readonly tier: TierSpec;
}

/** What the fluid needs to know about the ticks of one frame. */
export interface FluidFrame {
  /** Substeps of this frame, all ticks together. */
  readonly substeps: number;
  /** Seconds of one substep. */
  readonly dt: number;
  readonly gravity: Vec3;
  readonly settings: Readonly<Settings>;
  readonly pour: Stream | null;
  readonly blow: Blow | null;
  readonly wipe: Wipe | null;
  readonly poke?: Poke | null;
}

export interface Fluid extends FluidResources {
  /** Gradient of the distance to the object and the distance, for the film on the object. */
  readonly sdf: GPUTextureView;
  /** Live particles at the end of a recent frame. */
  readonly live: number;
  /** Particles removed because they held a bad number, since the start. */
  readonly bad: number;
  /** Emits the particles of the frame and writes the uniforms of its substeps. Before its encoder is submitted. */
  plan(frame: FluidFrame): void;
  /** Uploads the uniforms of a substep. False when there is no particle, and then there are no stages to record. */
  begin(encoder: GPUCommandEncoder, substep: number): boolean;
  /** New particles, gravity, blow and wipe, and the sort into cells. */
  sort(pass: GPUComputePassEncoder): void;
  /** Neighbour lists, and which springs exist. */
  neighbours(pass: GPUComputePassEncoder): void;
  /** One iteration of the density and spring corrections; `contact` applies them. */
  correct(pass: GPUComputePassEncoder): void;
  contact(pass: GPUComputePassEncoder): void;
  /** Velocity from the movement, with friction and adhesion on the object. The fabric has its turn after it. */
  velocity(pass: GPUComputePassEncoder): void;
  /** Viscosity and cohesion, and back to the slots. */
  finalize(pass: GPUComputePassEncoder): void;
  /** Particle slots in use in the substep that was begun last. */
  readonly slots: number;
  /**
   * What the renderer draws, after the last substep of a frame. Returns how to read the counters after the submit, or
   * null when there is nothing to read.
   */
  writeOutputs(encoder: GPUCommandEncoder, pass: () => GPUComputePassEncoder): (() => Promise<void>) | null;
  setBudget(particles: number): void;
  /** Removes every particle. */
  clear(): void;
  read(source: Extract<ReadbackSource, `fluid.${string}`>): Promise<Float32Array>;
  destroy(): void;
}

const IN_FLIGHT = 3;
/** Strings that may appear before the CPU learns of them. */
const STRING_MARGIN = 512;
/** The tag of such a tether for shaders/threads.wgsl: the state TAIL, of whichever generation the slot holds. */
const TAIL_TAG = 0x80000002;

export async function createFluid(context: FluidContext, field: DistanceField, seed: number): Promise<Fluid> {
  const { renderer, factory, modules, tier } = context;
  const pool = context.pool.scope();
  const { device } = pool;
  const resources = createFluidResources(renderer, pool, tier);
  const { buffers: b, outputs, capacity, maxStrings } = resources;
  const maxSubsteps = MAX_TICKS_PER_FRAME * tier.substepsPerTick;

  // The same field as the fabric collides with.
  // shortcut: a second copy (16.8 MB at High), share the texture of createFabric when it hands it out.
  const sdf = device.createTexture({
    label: 'fluid.sdf', size: [field.resolution, field.resolution, field.resolution], dimension: '3d',
    format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  pool.own(() => sdf.destroy());
  device.queue.writeTexture(
    { texture: sdf }, new Float16Array(field.data), { bytesPerRow: field.resolution * 8, rowsPerImage: field.resolution },
    [field.resolution, field.resolution, field.resolution],
  );
  const sdfView = sdf.createView();
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  const uniform = (label: string, size: number) => pool.buffer(label, size, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const paramsBuffer = uniform('fluid.params', PARAMS_BYTES);
  const emissionBuffer = uniform('fluid.emission', EMISSION_BYTES);
  // The uniforms of every substep of a frame, copied into the two above before the substep.
  const stride = PARAMS_BYTES + EMISSION_BYTES;
  const steps = pool.buffer('fluid.steps', maxSubsteps * stride, GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
  const data = new ArrayBuffer(maxSubsteps * stride);

  const p = { buffer: paramsBuffer };
  const position = { buffer: b.position };
  const velocity = { buffer: b.velocity };
  const flags = { buffer: b.flags };
  const sortedPosition = { buffer: b.sortedPosition };
  const predicted = { buffer: b.predicted };
  const sortedVelocity = { buffer: b.sortedVelocity };
  const sortedSlot = { buffer: b.sortedSlot };
  const slotSorted = { buffer: b.slotSorted };
  const cells = { buffer: b.cells };
  const sums = { buffer: b.sums };
  const neighbourList = { buffer: b.neighbours };
  const lambda = { buffer: b.lambda };
  const delta = { buffer: b.delta };
  const springs = { buffer: b.springs };
  const follower = { buffer: b.follower };
  const counts = { buffer: b.counts };
  const tether = { buffer: b.tether };
  const nextTether = { buffer: b.nextTether };
  const kernel = (module: keyof FluidModules, entry: string, bindings: Record<number, GPUBindingResource>) =>
    factory.create(modules[module], entry, bindings);

  const emit = await kernel('emit', 'emit', {
    0: p, 1: position, 2: velocity, 3: flags, 13: springs, 17: { buffer: emissionBuffer },
  });
  const predict = await kernel('sort', 'predict', { 0: p, 1: position, 2: velocity, 14: counts });
  const countParticles = await kernel('sort', 'countParticles', { 0: p, 1: position, 2: velocity, 9: cells });
  const scatter = await kernel('sort', 'scatter', {
    0: p, 1: position, 2: velocity, 3: flags, 4: sortedPosition, 5: predicted, 7: sortedSlot, 8: slotSorted, 9: cells,
  });
  const scanBlocks = await kernel('scan', 'scanBlocks', { 0: cells, 1: sums });
  const scanSums = await kernel('scan', 'scanSums', { 1: sums });
  const addSums = await kernel('scan', 'addSums', { 0: cells, 1: sums });
  const findNeighbours = await kernel('density', 'findNeighbours', { 0: p, 5: predicted, 9: cells, 10: neighbourList });
  const computeLambda = await kernel('density', 'computeLambda', {
    0: p, 5: predicted, 9: cells, 10: neighbourList, 11: lambda,
  });
  const computeDelta = await kernel('density', 'computeDelta', {
    0: p, 5: predicted, 9: cells, 10: neighbourList, 11: lambda, 12: delta,
  });
  const updateSprings = await kernel('springs', 'updateSprings', {
    0: p, 2: velocity, 5: predicted, 7: sortedSlot, 8: slotSorted, 9: cells, 10: neighbourList, 13: springs,
  });
  const solveSprings = await kernel('springs', 'solveSprings', {
    0: p, 5: predicted, 7: sortedSlot, 8: slotSorted, 9: cells, 12: delta, 13: springs,
  });
  const applyContact = await kernel('contact', 'applyContact', {
    0: p, 4: sortedPosition, 5: predicted, 9: cells, 12: delta, 15: sdfView, 16: sampler,
  });
  const computeVelocity = await kernel('contact', 'computeVelocity', {
    0: p, 2: velocity, 4: sortedPosition, 5: predicted, 6: sortedVelocity, 7: sortedSlot, 9: cells, 15: sdfView, 16: sampler,
  });
  const finalize = await kernel('finalize', 'finalize', {
    0: p, 1: position, 2: velocity, 3: flags, 5: predicted, 6: sortedVelocity, 7: sortedSlot, 9: cells, 10: neighbourList,
  });
  const jiggle = await kernel('jiggle', 'jiggle', {
    0: p, 5: predicted, 7: sortedSlot, 9: cells, 13: springs, 28: follower,
  });
  const drawWobble = await kernel('jiggle', 'drawWobble', {
    0: p, 5: predicted, 7: sortedSlot, 9: cells, 15: sdfView, 16: sampler, 22: { buffer: b.outPosition }, 28: follower,
  });
  const writeParticles = await kernel('output', 'writeParticles', {
    0: p, 2: velocity, 5: predicted, 7: sortedSlot, 9: cells, 10: neighbourList,     22: { buffer: b.outPosition }, 23: { buffer: b.outAxis }, 24: { buffer: b.outVelocity },
  });
  const findStrings = await kernel('springs', 'findStrings', {
    0: p, 5: predicted, 7: sortedSlot, 8: slotSorted, 9: cells, 13: springs,
    19: { buffer: b.stringA }, 20: { buffer: b.stringB }, 21: counts,
  });

  const findThreads = await kernel('threads', 'findThreads', {
    0: p, 2: velocity, 5: predicted, 7: sortedSlot, 9: cells, 10: neighbourList, 15: sdfView, 16: sampler, 25: tether,
    26: nextTether,
  });
  const keepThreads = await kernel('threads', 'keepThreads', {
    0: p, 5: predicted, 7: sortedSlot, 9: cells, 15: sdfView, 16: sampler, 25: tether, 26: nextTether,
  });
  const holdThreads = await kernel('threads', 'holdThreads', { 0: p, 5: predicted, 7: sortedSlot, 9: cells, 25: tether });
  const claimThreads = await kernel('threads', 'claimThreads', {
    0: p, 5: predicted, 7: sortedSlot, 9: cells, 25: tether, 27: nextTether,
  });
  const drawThreads = await kernel('threads', 'drawThreads', {
    0: p, 5: predicted, 7: sortedSlot, 9: cells, 19: { buffer: b.stringA }, 20: { buffer: b.stringB }, 21: counts, 25: tether,
    27: nextTether,
  });

  const ring = new SlotRing(capacity);
  const nozzle = new Nozzle();
  /** The pour of the last frame with a substep. */
  let from: Stream | null = null;
  /** Fluids emitted since the last clear: only they cost spring passes. */
  const poured = new Set<FluidId>();
  let springsExist = false;
  let springsPull = false;
  let threadsExist = false;
  let firmExists = false;
  /** The newest layer of the stream: its first slots are the middle of it. */
  let newest: { first: number; count: number; at: Vec3 } | null = null;
  let substepsDone = 0;
  const planned: { slots: number; groups: number }[] = [];
  let current = { slots: 0, groups: 0 };
  let live = 0;
  let bad = 0;
  /** Counters that were on their way at a clear are out of date. */
  let epoch = 0;
  const free = Array.from({ length: IN_FLIGHT }, (_, i) =>
    pool.buffer(`fluid.readCounts${i}`, 16, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST));

  const groups = () => Math.ceil(current.slots / 64);
  const overSlots = (pass: GPUComputePassEncoder, ...kernels: Kernel[]) => {
    for (const each of kernels) dispatch(pass, each, groups());
  };
  const submit = (record: (encoder: GPUCommandEncoder) => void) => {
    const encoder = device.createCommandEncoder();
    record(encoder);
    device.queue.submit([encoder.finish()]);
  };

  /** The pour stopped: the end of the stream stays tied to where the nozzle was, until that thread breaks. */
  function cutOff(settings: Readonly<Settings>, dt: number): void {
    if (!from || !newest || fluidNumbers(settings, from.fluid, dt).threadLife === 0) return;
    const record = new ArrayBuffer(TETHER_BYTES);
    new Float32Array(record).set(newest.at);
    const words = new Uint32Array(record);
    // The first particle of a layer is in the middle of the stream. One strand: several would hide each other.
    const slot = newest.first % ring.budget;
    words[5] = slot;
    words[6] = TAIL_TAG;
    device.queue.writeBuffer(b.tether, slot * TETHER_BYTES, record);
    newest = null;
  }

  return {
    ...resources,
    sdf: sdfView,
    get live() {
      return Math.min(live, ring.budget);
    },
    get bad() {
      return bad;
    },
    get slots() {
      return current.slots;
    },

    plan({ substeps, dt, gravity, settings, pour, blow, wipe, poke }) {
      planned.length = 0;
      if (!pour) {
        cutOff(settings, dt);
        nozzle.stop();
        from = null;
      }
      for (let i = 0; i < substeps; i++) {
        const at = i * stride;
        let emitGroups = 0;
        if (pour) {
          // A moving nozzle leaves its particles along the whole path since the last frame.
          const stream = between(from ?? pour, pour, (i + 1) / substeps);
          emitGroups = nozzle.emit(data, (at + PARAMS_BYTES) / 4, stream, ring, tier.particleSpacing, dt);
          if (emitGroups > 0) {
            poured.add(pour.fluid);
            const [first, count] = new Uint32Array(data, at + PARAMS_BYTES, 2);
            newest = { first: first!, count: count!, at: stream.position };
          }
        }
        writeParams(data, at / 4, tier, settings, {
          dt, gravity, slots: ring.used, ring: ring.budget, blow, wipe, poke,
          seed: Math.imul(seed + 1, 0x9e3779b1) + substepsDone++,
        });
        planned.push({ slots: ring.used, groups: emitGroups });
      }
      if (pour && substeps > 0) from = pour;
      const active = [...poured].map((id) => fluidNumbers(settings, id, dt)).filter((n) => n.springs);
      springsExist = active.length > 0;
      firmExists = active.some((n) => n.firm > 0);
      springsPull = active.some((n) => n.springStiffness > 0 || n.stringStiffness > 0);
      // Stays on: only these kernels take the SAGS flag off again, also when no fluid pulls threads any more.
      threadsExist ||= active.some((n) => n.threadLife > 0);
      if (substeps > 0) device.queue.writeBuffer(steps, 0, data, 0, substeps * stride);
    },

    begin(encoder, substep) {
      current = planned[substep]!;
      if (current.slots === 0) return false;
      encoder.copyBufferToBuffer(steps, substep * stride, paramsBuffer, 0, PARAMS_BYTES);
      if (current.groups > 0) {
        encoder.copyBufferToBuffer(steps, substep * stride + PARAMS_BYTES, emissionBuffer, 0, EMISSION_BYTES);
      }
      encoder.clearBuffer(b.cells);
      return true;
    },

    sort(pass) {
      dispatch(pass, emit, current.groups);
      overSlots(pass, predict, countParticles);
      dispatch(pass, scanBlocks, PARTICLE_CELLS / 256);
      dispatch(pass, scanSums, Math.ceil(PARTICLE_CELLS / 65536));
      dispatch(pass, addSums, PARTICLE_CELLS / 256);
      overSlots(pass, scatter);
    },

    neighbours(pass) {
      overSlots(pass, findNeighbours);
      if (springsExist) overSlots(pass, updateSprings);
      if (threadsExist) overSlots(pass, findThreads, keepThreads);
    },

    correct(pass) {
      overSlots(pass, computeLambda, computeDelta);
      if (springsPull) overSlots(pass, solveSprings);
    },

    contact(pass) {
      overSlots(pass, applyContact);
      if (threadsExist) overSlots(pass, holdThreads);
    },

    velocity(pass) {
      overSlots(pass, computeVelocity);
    },

    finalize(pass) {
      overSlots(pass, finalize);
      if (firmExists) overSlots(pass, jiggle);
    },

    writeOutputs(encoder, pass) {
      outputs.fluid.count = ring.used;
      outputs.strings.count = springsExist ? Math.min(maxStrings, outputs.strings.count || STRING_MARGIN) : 0;
      if (ring.used === 0) return null;
      // Behind the last string there is nothing to draw, and the two counters of the strings start again.
      encoder.clearBuffer(b.stringA);
      encoder.clearBuffer(b.stringB);
      encoder.clearBuffer(b.counts, 8, 8);
      if (threadsExist) encoder.clearBuffer(b.nextTether, 0, capacity * 8);
      const compute = pass();
      dispatch(compute, writeParticles, Math.ceil(ring.used / 64));
      if (firmExists) dispatch(compute, drawWobble, Math.ceil(ring.used / 64));
      if (springsExist) dispatch(compute, findStrings, Math.ceil(ring.used / 64));
      if (threadsExist) {
        dispatch(compute, claimThreads, Math.ceil(ring.used / 64));
        dispatch(compute, drawThreads, Math.ceil(ring.used / 64));
      }
      compute.end();
      const last = (PARTICLE_CELLS - 1) * 4;
      encoder.copyBufferToBuffer(b.cells, last, b.particleArgs, 4, 4);
      encoder.copyBufferToBuffer(b.cells, last, b.counts, 4, 4);
      encoder.copyBufferToBuffer(b.counts, 12, b.stringArgs, 4, 4);

      const staging = free.pop();
      if (!staging) return null;
      encoder.copyBufferToBuffer(b.counts, 0, staging, 0, 16);
      const sentAt = epoch;
      return async () => {
        try {
          await staging.mapAsync(GPUMapMode.READ);
        } catch {
          return; // destroyed with its object, or the device is lost
        }
        const [removed, alive, , strings] = new Uint32Array(staging.getMappedRange());
        staging.unmap();
        free.push(staging);
        if (sentAt !== epoch) return;
        bad = removed!;
        live = alive!;
        if (springsExist) outputs.strings.count = Math.min(maxStrings, strings! + STRING_MARGIN);
      };
    },

    setBudget(particles) {
      const emptied = ring.resize(Math.min(capacity, Math.max(0, Math.round(particles))));
      outputs.fluid.count = ring.used;
      if (!emptied) return;
      const [first, end] = emptied;
      submit((encoder) => encoder.clearBuffer(b.position, first * 16, (end - first) * 16));
    },

    clear() {
      ring.clear();
      nozzle.stop();
      from = null;
      poured.clear();
      springsExist = springsPull = threadsExist = firmExists = false;
      newest = null;
      planned.length = 0;
      live = 0;
      epoch++;
      outputs.fluid.count = outputs.strings.count = 0;
      submit((encoder) => {
        for (const buffer of [b.position, b.springs, b.follower, b.tether, b.cells, b.stringA, b.stringB]) {
          encoder.clearBuffer(buffer);
        }
        encoder.clearBuffer(b.counts, 4, 12);
        encoder.clearBuffer(b.particleArgs, 4, 4);
        encoder.clearBuffer(b.stringArgs, 4, 4);
      });
    },

    async read(source) {
      const count = new Uint32Array(await readBuffer(device, b.counts))[1]!;
      const floats = async (buffer: GPUBuffer) => new Float32Array(await readBuffer(device, buffer), 0, count * 4);
      if (source === 'fluid.position') return floats(b.outPosition);
      if (source === 'fluid.axis') return floats(b.outAxis);
      if (source === 'fluid.velocity') return floats(b.outVelocity);
      const words = new Uint32Array(await readBuffer(device, b.predicted));
      const moving = await floats(b.sortedVelocity);
      const contact = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        const bits = words[i * 4 + 3]!;
        const side = (bits >> 2) & 3;
        contact.set([side === 1 ? 1 : side === 2 ? -1 : 0, bits & 16 ? 1 : 0, bits & 32 ? 1 : 0, moving[i * 4 + 3]!], i * 4);
      }
      return contact;
    },

    destroy: () => pool.destroy(),
  };
}

/** The kind of a fluid, as the shaders store it. */
export const kindOf = (fluid: FluidId) => FLUID_IDS.indexOf(fluid);
