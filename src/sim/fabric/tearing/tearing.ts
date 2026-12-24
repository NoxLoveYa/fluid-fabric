// Tearing and cutting of one fabric: the kernels that change fabricState, the loose threads of its torn rims, the undo
// snapshots, and what the CPU learns of the damage. The solver and the outputs only read fabricState.

import type { WebGPURenderer } from 'three/webgpu';
import { TICK_RATE, type TierSpec } from '../../../contracts/quality';
import type { FabricType } from '../../../contracts/settings';
import type { SegmentOutputs, Vec3 } from '../../../contracts/simulation';
import { weaveCells } from '../../../contracts/weave';
import type { FabricGrid } from '../../../geometry/fabricGrid';
import { PRETENSION } from '../../../geometry/fabricGrid';
import { compileModule, dispatch, type GpuPool, type Kernel, type KernelFactory } from '../../../gpu/kernel';
import { readBuffer } from '../../../gpu/readback';
import type { FabricHit } from '../picking';
import paramsCode from '../shaders/params.wgsl?raw';
import { seenStart, TEAR_CHARACTERS, tearLimits, type TearCharacter } from './character';
import { cutCells, type CutGrid, type CutPoint } from './cutPath';
import { SNAPSHOT_SLOTS, TearHistory } from './history';
import { createLooseThreads } from './looseThreads';
import { freePieces } from './pieces';
import editCode from './shaders/edit.wgsl?raw';
import gridCode from './shaders/grid.wgsl?raw';
import tearCode from './shaders/tear.wgsl?raw';
import threadsCode from './shaders/threads.wgsl?raw';
import threadSpawnCode from './shaders/threadSpawn.wgsl?raw';

/** Cells that one frame can cut. */
const CUT_CAPACITY = 1023;
/** Reads of the counters under way. A frame that finds none free skips its read; the next one sees the same totals. */
const IN_FLIGHT = 3;
// The places in `tearCounts`, as in shaders/grid.wgsl.
export const COUNT_BYTES = 19 * 4;
/** Where tearCounts holds the workgroups of the pass that holds a ladder, zero without one (shaders/grid.wgsl). */
export const LADDER_ARGS_OFFSET = 16 * 4;
const LADDER_ARGS_BYTES = 3 * 4;
const DEAD_NOW = 0;
const BROKEN = 1;
const KILLED = 2;
const SUM = 3;
const STROKE = 7;
const STROKE_PLACES = 5;
const LOSS = 12;
const MATURED = 13;
const THREADS = 14;
const PLACE_SCALE = 256;
/** Bytes of the `Rule` struct of shaders/grid.wgsl. */
const RULE_BYTES = 96;
/** Rows that a ladder runs in a second, each way. */
const RUN_SPEED = 80;

export interface TearingModules {
  readonly tear: GPUShaderModule;
  readonly edit: GPUShaderModule;
  readonly threads: GPUShaderModule;
}

export async function compileTearingModules(device: GPUDevice): Promise<TearingModules> {
  const [tear, edit, threads] = await Promise.all([
    compileModule(device, 'fabricTear', paramsCode + gridCode + threadSpawnCode + tearCode),
    compileModule(device, 'fabricEdit', paramsCode + gridCode + editCode),
    compileModule(device, 'fabricThreads', paramsCode + gridCode + threadsCode),
  ]);
  return { tear, edit, threads };
}

export interface TearListener {
  torn(event: { cells: number; position: Vec3 }): void;
  depth(steps: number): void;
}

export interface TornFabric {
  readonly grid: FabricGrid;
  readonly vertices: number;
  readonly state: {
    readonly position: GPUBuffer; readonly previous: GPUBuffer; readonly anchor: GPUBuffer; readonly rest: GPUBuffer;
    readonly torn: GPUBuffer; readonly params: GPUBuffer; readonly tearCounts: GPUBuffer;
  };
  /** The distance field of the object. */
  readonly sdf: { readonly view: GPUTextureView; readonly sampler: GPUSampler };
}

export interface Tearing {
  /** Dead cells. */
  readonly torn: number;
  /** Grows on undo and reset: what was asked about the cloth before them no longer holds. */
  readonly epoch: number;
  /** The loose threads at torn rims. */
  readonly threads: SegmentOutputs;
  /** The buffers behind `threads`, which tests read back. */
  readonly threadBuffers: { readonly a: GPUBuffer; readonly b: GPUBuffer; readonly drawArgs: GPUBuffer };
  /** The settings of the frame. Before its encoder is submitted. */
  plan(type: FabricType, tearStrength: number, netSize: number, timeScale: number, gravity: Vec3): void;
  /** What the solver does with torn fabric, for writeStep. */
  solver(): { curl: number; shrink: number; draw: number };
  /** A tool went down: what it tears from here on is one undo step. */
  beginStroke(): void;
  /** A place that the cut tool of one stroke has passed. */
  cut(stroke: number, hit: FabricHit | null): void;
  /**
   * Before the ticks of a frame: the snapshot of a new stroke, the cuts and the released pieces. True when the fabric
   * has changed, ticks or not.
   */
  prepare(encoder: GPUCommandEncoder, pass: () => GPUComputePassEncoder): boolean;
  /** After the substeps of one tick. */
  tick(pass: GPUComputePassEncoder): void;
  /** After the ticks. Returns how to read the counters after the submit, or null. */
  report(encoder: GPUCommandEncoder): (() => Promise<void>) | null;
  undo(): boolean;
  reset(): void;
  destroy(): void;
}

export interface TearingContext {
  readonly renderer: WebGPURenderer;
  readonly factory: KernelFactory;
  readonly pool: GpuPool;
  readonly modules: TearingModules;
  readonly tier: TierSpec;
}

export async function createTearing(
  context: TearingContext, fabric: TornFabric, seed: number, listener: TearListener,
): Promise<Tearing> {
  const { factory, modules } = context;
  const pool = context.pool.scope();
  const { device } = pool;
  const { grid, vertices, state } = fabric;
  const size = vertices * 4;

  const counts = state.tearCounts;
  const rule = pool.buffer('tearRule', RULE_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const maxThreads = context.tier.maxLooseThreads;
  const slots = pool.buffer('tearSnapshot', SNAPSHOT_SLOTS * size);
  const ladders = pool.buffer('tearLadders', SNAPSHOT_SLOTS * LADDER_ARGS_BYTES);
  const list = pool.buffer('tearCuts', (CUT_CAPACITY + 1) * 4);
  const freeMask = pool.buffer('tearFree', size);
  const staging = Array.from({ length: IN_FLIGHT }, (_, i) =>
    pool.buffer(`tearStaging${i}`, COUNT_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST));

  const common = { 0: { buffer: state.params }, 4: { buffer: state.torn }, 5: { buffer: counts } };
  const position = { buffer: state.position };
  const tear = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(modules.tear, entry, bindings);
  const edit = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(modules.edit, entry, bindings);
  const anchor = { buffer: state.anchor };
  const rest = { buffer: state.rest };
  const ruled = { buffer: rule };
  const loose = createLooseThreads({
    renderer: context.renderer, factory, pool, module: modules.threads,
    bindings: { ...common, 1: position, 6: ruled, 10: fabric.sdf.view, 11: fabric.sdf.sampler },
  }, maxThreads);
  const [, begin, pace, fatigue, cells, derive, cutKernel, release, mend] = await Promise.all([
    loose.ready,
    tear('begin', { 4: common[4], 5: common[5], 6: ruled, 8: { buffer: loose.drawArgs }, 9: { buffer: loose.workArgs } }),
    tear('pace', { 0: common[0], 2: anchor, 5: common[5], 6: ruled }),
    tear('fatigue', { ...common, 1: position, 2: anchor, 3: rest, 6: ruled }),
    tear('cells', { ...common, 1: position, 6: ruled }),
    tear('derive', { ...common, 1: position, 2: anchor, 3: rest, 6: ruled, 7: { buffer: loose.buffer } }),
    edit('cut', { 4: common[4], 5: common[5], 1: position, 7: { buffer: list } }),
    edit('release', { 0: common[0], 4: common[4], 8: { buffer: freeMask } }),
    edit('mend', { 0: common[0], 4: common[4], 1: position, 2: { buffer: state.previous }, 3: { buffer: state.anchor } }),
  ]);

  const [around, along] = grid.cells;
  const cutGrid: CutGrid = {
    cells: grid.cells, closedV: grid.closedV,
    cellSize: [(grid.uvWorldSize[0] * PRETENSION) / around, (grid.uvWorldSize[1] * PRETENSION) / along],
  };
  const groups = Math.ceil(vertices / 64);
  const over = (pass: GPUComputePassEncoder, kernel: Kernel) => dispatch(pass, kernel, groups);

  const history = new TearHistory();
  /** Dead cells when the snapshot in each slot was taken. */
  const tornAt = new Array<number>(SNAPSHOT_SLOTS).fill(0);
  const strokes = new Map<number, CutPoint>();
  const seen = new Uint32Array(COUNT_BYTES / 4);
  let character: TearCharacter = TEAR_CHARACTERS.fishnet;
  let torn = 0;
  let slot: number | null = null;
  let cuts: number[] = [];
  let releasing = false;
  let filling = false;
  let stale = false;
  /** Grows on undo and reset; what was read before them is dropped. */
  let epoch = 0;
  /** The time scale of the last frame that moved. */
  let speed = 1;
  let paused = false;
  let disposed = false;

  const tickPasses = (pass: GPUComputePassEncoder) => {
    dispatch(pass, pace, 1);
    over(pass, cells);
    over(pass, derive);
  };
  const threadCount = { buffer: counts, offset: THREADS * 4 };

  // Which pieces are cut free is found on the CPU, a few frames after the tear that freed them.
  async function findPieces(): Promise<void> {
    if (filling) {
      stale = true;
      return;
    }
    filling = true;
    const at = epoch;
    try {
      const words = new Uint32Array(await readBuffer(device, state.torn));
      const mask = !disposed && at === epoch ? freePieces(words, grid) : null;
      if (mask) {
        device.queue.writeBuffer(freeMask, 0, mask);
        releasing = true;
      }
    } catch {
      return; // destroyed with its object, or the device is lost
    } finally {
      filling = false;
    }
    if (stale) {
      stale = false;
      await findPieces();
    }
  }

  function take(values: Uint32Array, serial: number): void {
    torn = values[DEAD_NOW]!;
    const delta = (k: number) => (values[k]! - seen[k]!) | 0;
    const [newBroken, killed] = [delta(BROKEN), delta(KILLED)];
    const place = [0, 1, 2].map((k) => delta(SUM + k) / (PLACE_SCALE * Math.max(1, killed))) as unknown as Vec3;
    const matured = delta(MATURED);
    seen.set(values);
    loose.outputs.count = maxThreads && Math.min(values[THREADS]!, maxThreads) * (loose.outputs.maxCount / maxThreads);
    if (newBroken > 0 && history.commit(serial)) listener.depth(history.depth);
    if (killed > 0) listener.torn({ cells: killed, position: place });
    // A cut separates only when the threads across it have given way.
    if (newBroken > 0 || killed > 0 || matured > 0) void findPieces();
  }

  /** Forgets what is under way, and counts from zero again. */
  function restart(encoder: GPUCommandEncoder): void {
    encoder.clearBuffer(counts);
    seen.fill(0);
    epoch++;
    slot = null;
    cuts = [];
    releasing = false;
    stale = false;
    strokes.clear();
    loose.outputs.count = 0;
    loose.hide(encoder);
  }

  return {
    get torn() {
      return torn;
    },
    get epoch() {
      return epoch;
    },
    get threads() {
      return loose.outputs;
    },
    threadBuffers: loose.drawn,
    plan(type, tearStrength, netSize, timeScale, gravity) {
      character = TEAR_CHARACTERS[type];
      const limits = tearLimits(tearStrength, character);
      const { share, length: [shortest, longest], radius } = character.threads;
      const data = new ArrayBuffer(RULE_BYTES);
      const floats = new Float32Array(data);
      const words = new Uint32Array(data);
      floats.set([limits.limit, limits.carry, (255 * character.rate * timeScale) / TICK_RATE, character.ragged]);
      words.set([seed >>> 0, character.ladder ? 1 : 0], 4);
      floats.set([limits.stop, character.reach, timeScale], 6);
      words[9] = Math.round((256 * RUN_SPEED * timeScale) / TICK_RATE);
      floats.set([shortest, longest, share, radius], 10);
      words[14] = maxThreads;
      words[22] = character.ring;
      floats[23] = seenStart(context.tier.tubeGrid[0]);
      const step = timeScale / TICK_RATE;
      floats.set([...gravity.map((g) => g * step * step), timeScale > 0 ? timeScale / speed : 1], 16);
      if (timeScale > 0) speed = timeScale;
      paused = timeScale === 0;
      // The one fabric whose threads are far enough apart to see where each of them ends.
      if (type === 'fishnet') {
        const [u, v] = weaveCells(grid.uvWorldSize, netSize);
        floats.set([u / around, v / along], 20);
      }
      device.queue.writeBuffer(rule, 0, data);
    },
    solver: () => ({ curl: character.curl, shrink: character.shrink, draw: character.draw }),
    beginStroke() {
      slot = history.begin();
    },
    cut(stroke, hit) {
      if (!hit) return;
      const to: CutPoint = { at: hit.grid, position: hit.position };
      for (const cell of cutCells(strokes.get(stroke) ?? null, to, cutGrid)) cuts.push(cell);
      strokes.set(stroke, to);
    },
    prepare(encoder, pass) {
      if (slot !== null) {
        encoder.copyBufferToBuffer(state.torn, 0, slots, slot * size, size);
        encoder.copyBufferToBuffer(counts, LADDER_ARGS_OFFSET, ladders, slot * LADDER_ARGS_BYTES, LADDER_ARGS_BYTES);
        loose.keep(encoder, slot, threadCount);
        encoder.clearBuffer(counts, STROKE * 4, STROKE_PLACES * 4);
        encoder.clearBuffer(counts, LOSS * 4, 4);
        tornAt[slot] = torn;
        slot = null;
      }
      if (cuts.length === 0 && !releasing) return false;
      const compute = pass();
      if (cuts.length > 0) {
        const now = cuts.splice(0, CUT_CAPACITY);
        device.queue.writeBuffer(list, 0, new Uint32Array([now.length, ...now]));
        dispatch(compute, cutKernel, Math.ceil(now.length / 64));
      }
      if (releasing) over(compute, release);
      releasing = false;
      // Paused, no tick will show what was cut or let go. Otherwise the next tick does: an extra step here would come
      // at whatever frame the answer arrives in, and the rip would grow differently at every frame rate.
      if (paused) {
        dispatch(compute, begin, 1);
        tickPasses(compute);
      }
      compute.end();
      return true;
    },
    tick(pass) {
      dispatch(pass, begin, 1);
      over(pass, fatigue);
      tickPasses(pass);
      loose.move(pass);
    },
    report(encoder) {
      const target = staging.pop();
      if (!target) return null;
      encoder.copyBufferToBuffer(counts, 0, target, 0, COUNT_BYTES);
      const [at, serial] = [epoch, history.serial];
      return async () => {
        let mapped: ArrayBuffer;
        try {
          await target.mapAsync(GPUMapMode.READ);
          mapped = target.getMappedRange(); // fails too when the buffer goes just after the map
        } catch {
          return; // destroyed with its object, or the device is lost
        }
        const values = new Uint32Array(mapped.slice(0));
        target.unmap();
        staging.push(target);
        if (!disposed && at === epoch) take(values, serial);
      };
    },
    undo() {
      const from = history.undo();
      if (from === null) return false;
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass({ label: 'mend' });
      over(pass, mend);
      pass.end();
      encoder.copyBufferToBuffer(slots, from * size, state.torn, 0, size);
      restart(encoder);
      encoder.copyBufferToBuffer(ladders, from * LADDER_ARGS_BYTES, counts, LADDER_ARGS_OFFSET, LADDER_ARGS_BYTES);
      loose.restore(encoder, from, threadCount);
      // Counts the threads of that step, and draws them where they belong, also while time stands still.
      const redraw = encoder.beginComputePass({ label: 'threads' });
      dispatch(redraw, begin, 1);
      loose.move(redraw);
      redraw.end();
      device.queue.submit([encoder.finish()]);
      torn = tornAt[from]!;
      listener.depth(history.depth);
      return true;
    },
    reset() {
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(state.torn);
      restart(encoder);
      device.queue.submit([encoder.finish()]);
      history.clear();
      torn = 0;
    },
    destroy() {
      disposed = true;
      pool.destroy();
    },
  };
}
