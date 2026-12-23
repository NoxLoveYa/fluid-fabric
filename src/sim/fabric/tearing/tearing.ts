// Tearing and cutting of one fabric: the kernels that change fabricState, the undo snapshots, and what the CPU learns
// of the damage. The solver and the outputs only read fabricState.

import { TICK_RATE } from '../../../contracts/quality';
import type { FabricType } from '../../../contracts/settings';
import type { Vec3 } from '../../../contracts/simulation';
import type { FabricGrid } from '../../../geometry/fabricGrid';
import { PRETENSION } from '../../../geometry/fabricGrid';
import { compileModule, dispatch, type GpuPool, type Kernel, type KernelFactory } from '../../../gpu/kernel';
import { readBuffer } from '../../../gpu/readback';
import type { FabricHit } from '../picking';
import paramsCode from '../shaders/params.wgsl?raw';
import { TEAR_CHARACTERS, tearLimits, type TearCharacter } from './character';
import { cutCells, type CutGrid, type CutPoint } from './cutPath';
import { SNAPSHOT_SLOTS, TearHistory } from './history';
import { freePieces } from './pieces';
import editCode from './shaders/edit.wgsl?raw';
import gridCode from './shaders/grid.wgsl?raw';
import tearCode from './shaders/tear.wgsl?raw';

/** Cells that one frame can cut. */
const CUT_CAPACITY = 1023;
/** Reads of the counters under way. A frame that finds none free skips its read; the next one sees the same totals. */
const IN_FLIGHT = 3;
const COUNT_BYTES = 9 * 4;
const DEAD_NOW = 0;
const BROKEN = 1;
const KILLED = 2;
const SUM = 3;
const STROKE = 7;
const PLACE_SCALE = 256;
/** Share of the guide of a pull that is left once this many threads of the stroke are broken. */
const GUIDE_LEFT = 0.3;
const GUIDE_BROKEN = 8;

export interface TearingModules {
  readonly tear: GPUShaderModule;
  readonly edit: GPUShaderModule;
}

export async function compileTearingModules(device: GPUDevice): Promise<TearingModules> {
  const [tear, edit] = await Promise.all([
    compileModule(device, 'fabricTear', paramsCode + gridCode + tearCode),
    compileModule(device, 'fabricEdit', paramsCode + gridCode + editCode),
  ]);
  return { tear, edit };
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
    readonly torn: GPUBuffer; readonly params: GPUBuffer;
  };
}

export interface Tearing {
  /** Dead cells. */
  readonly torn: number;
  /** The settings of the frame. Before its encoder is submitted. */
  plan(type: FabricType, tearStrength: number, timeScale: number, seconds: number): void;
  /** What the solver does with torn fabric, for writeStep. */
  solver(): { guide: number; curl: number; shrink: number };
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

export async function createTearing(
  context: { readonly factory: KernelFactory; readonly pool: GpuPool; readonly modules: TearingModules },
  fabric: TornFabric, seed: number, listener: TearListener,
): Promise<Tearing> {
  const { factory, modules } = context;
  const pool = context.pool.scope();
  const { device } = pool;
  const { grid, vertices, state } = fabric;
  const size = vertices * 4;

  const counts = pool.buffer('tearCounts', COUNT_BYTES);
  const rule = pool.buffer('tearRule', 32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const slots = pool.buffer('tearSnapshot', SNAPSHOT_SLOTS * size);
  const list = pool.buffer('tearCuts', (CUT_CAPACITY + 1) * 4);
  const freeMask = pool.buffer('tearFree', size);
  const staging = Array.from({ length: IN_FLIGHT }, (_, i) =>
    pool.buffer(`tearStaging${i}`, COUNT_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST));

  const common = { 0: { buffer: state.params }, 4: { buffer: state.torn }, 5: { buffer: counts } };
  const position = { buffer: state.position };
  const tear = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(modules.tear, entry, bindings);
  const edit = (entry: string, bindings: Record<number, GPUBindingResource>) => factory.create(modules.edit, entry, bindings);
  const begin = await tear('begin', { 5: common[5] });
  const fatigue = await tear('fatigue', { ...common, 1: position, 2: { buffer: state.anchor }, 3: { buffer: state.rest }, 6: { buffer: rule } });
  const cells = await tear('cells', { ...common, 1: position });
  const derive = await tear('derive', { ...common, 3: { buffer: state.rest } });
  const cutKernel = await edit('cut', { 4: common[4], 5: common[5], 1: position, 7: { buffer: list } });
  const release = await edit('release', { 0: common[0], 4: common[4], 8: { buffer: freeMask } });
  const mend = await edit('mend', {
    0: common[0], 4: common[4], 1: position, 2: { buffer: state.previous }, 3: { buffer: state.anchor },
  });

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
  const seen = new Uint32Array(9);
  let character: TearCharacter = TEAR_CHARACTERS.fishnet;
  let torn = 0;
  let slot: number | null = null;
  let cuts: number[] = [];
  let releasing = false;
  let filling = false;
  let stale = false;
  /** Grows on undo and reset; what was read before them is dropped. */
  let epoch = 0;
  /** Broken in the stroke under way, and the share of the guide that this leaves. */
  let broken = 0;
  let guide = 1;
  let disposed = false;

  const tickPasses = (pass: GPUComputePassEncoder) => {
    over(pass, cells);
    over(pass, derive);
  };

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
    seen.set(values);
    if (newBroken > 0) {
      broken += newBroken;
      if (history.commit(serial)) listener.depth(history.depth);
    }
    if (killed > 0) listener.torn({ cells: killed, position: place });
    if (newBroken > 0 || killed > 0) void findPieces();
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
    broken = 0;
    guide = 1;
    strokes.clear();
  }

  return {
    get torn() {
      return torn;
    },
    plan(type, tearStrength, timeScale, seconds) {
      character = TEAR_CHARACTERS[type];
      const limits = tearLimits(tearStrength, character);
      const data = new ArrayBuffer(32);
      new Float32Array(data).set([limits.limit, limits.carry, (255 * character.rate * timeScale) / TICK_RATE, character.ragged]);
      new Uint32Array(data).set([seed >>> 0, character.ladder ? 1 : 0], 4);
      new Float32Array(data).set([limits.stop, character.reach], 6);
      device.queue.writeBuffer(rule, 0, data);
      const target = 1 - (1 - GUIDE_LEFT) * Math.min(1, broken / GUIDE_BROKEN);
      guide += (target - guide) * Math.min(1, seconds * 8);
    },
    solver: () => ({ guide, curl: character.curl, shrink: character.shrink }),
    beginStroke() {
      slot = history.begin();
      broken = 0;
      guide = 1;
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
        encoder.clearBuffer(counts, STROKE * 4, 8);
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
      dispatch(compute, begin, 1);
      tickPasses(compute);
      compute.end();
      return true;
    },
    tick(pass) {
      dispatch(pass, begin, 1);
      over(pass, fatigue);
      tickPasses(pass);
    },
    report(encoder) {
      const target = staging.pop();
      if (!target) return null;
      encoder.copyBufferToBuffer(counts, 0, target, 0, COUNT_BYTES);
      const [at, serial] = [epoch, history.serial];
      return async () => {
        try {
          await target.mapAsync(GPUMapMode.READ);
        } catch {
          return; // destroyed with its object, or the device is lost
        }
        const values = new Uint32Array(target.getMappedRange().slice(0));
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
