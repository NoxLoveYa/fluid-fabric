// The WebGL2 fallback: fabric and fluid are simulated in a worker (world.ts) on the CPU. `step` sends one frame there and never
// waits; the answer is copied into the outputs when it arrives. While the worker is busy, ticks beyond those of one
// frame are dropped, so nothing queues up.

import { type Data3DTexture, type DataTexture, DataUtils, type Texture } from 'three/webgpu';
import type { ObjectMeshData } from '../contracts/geometry';
import { MAX_TICKS_PER_FRAME, TIER_SPECS } from '../contracts/quality';
import type { SettingKey, Settings } from '../contracts/settings';
import type {
  FrameInput, PointerSample, ReadbackSource, SimBudget, SimCapabilities, SimCommand, SimEvents, SimOutputs, SimStats,
  Simulation, SimulationFactory, SimulationOptions,
} from '../contracts/simulation';
import { buildRestState, type RestState, type RestStateRequest } from '../geometry/restState';
import { FABRIC_TOOLS } from '../sim/fabric/tools';
import { TickClock } from '../sim/frame';
import { createOutputs, type CpuOutputs } from './outputs';
import type { FrameBuffers, FromWorker, ToWorker } from './protocol';
import { transferablesOf } from './protocol';
import type { WorldResult } from './world';

const STATS_INTERVAL = 0.25;
const MAX_ITERATIONS = 2;

/** A map as the floats of the contract. */
function fromHalf(texture: Texture): Float32Array {
  const data = (texture as DataTexture).image.data as Uint16Array;
  return Float32Array.from(data, (value) => DataUtils.fromHalfFloat(value));
}

/** What the unit tests replace, since there are no workers in Node. */
export interface Host {
  spawn(): Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror' | 'onmessageerror'>;
  build(request: RestStateRequest): Promise<RestState>;
}

const BROWSER: Host = {
  spawn: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
  build: buildRestState,
};

export const createCpuSimulation: SimulationFactory = (options) => createWithHost(options, BROWSER);

export async function createWithHost(options: SimulationOptions, host: Host): Promise<CpuSimulation> {
  const simulation = new CpuSimulation(options, host);
  try {
    await simulation.loadObject(options.object);
  } catch (error) {
    simulation.dispose();
    throw error;
  }
  return simulation;
}

export class CpuSimulation implements Simulation {
  readonly kind = 'cpu';
  readonly capabilities: SimCapabilities = {
    tools: new Set([...FABRIC_TOOLS, 'pour' as const, 'wipe' as const]), tearing: true, undoTear: true, strings: false, looseThreads: false,
  };
  nozzle: Simulation['nozzle'] = null;
  stats: SimStats = { liveParticles: 0, tornCells: 0, ticksLastFrame: 0, gpuMsPerTick: null };

  private readonly worker: ReturnType<Host['spawn']>;
  private current: CpuOutputs | null = null;
  /** The set of arrays, while it is not with the worker. */
  private buffers: FrameBuffers | null = null;
  private settings: Settings;
  private settingsChanged = false;
  private iterations: number;
  private maxParticles: number;
  private readonly clock = new TickClock();
  /** Ticks, seconds and pointer samples that wait for the worker. */
  private ticks = 0;
  private seconds = 0;
  private samples: PointerSample[] = [];
  /** Commands that were given after input that still waits. */
  private held: SimCommand[] = [];
  /** Why the worker is gone, or null. */
  private dead: Error | null = null;
  private sinceStats = 0;
  private framePending = false;
  /** The load that waits for the worker. */
  private loaded: { grid: RestState['grid']; resolve(): void; reject(error: Error): void } | null = null;
  private loading: Promise<void> = Promise.resolve();
  private waiting: (() => void)[] = [];
  private pendingHits: SimEvents['pointerHit'][] = [];
  private disposed = false;
  private readonly listeners = new Map<keyof SimEvents, Set<(payload: never) => void>>();

  constructor(private readonly options: SimulationOptions, private readonly host: Host) {
    this.settings = { ...options.settings };
    this.iterations = TIER_SPECS[options.tier].fabricIterations;
    this.maxParticles = TIER_SPECS[options.tier].maxParticles;
    this.worker = host.spawn();
    this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => this.receive(data);
    this.worker.onerror = (event) => this.die(event.message || 'the simulation worker failed');
    this.worker.onmessageerror = () => this.die('the simulation worker sent an unreadable message');
  }

  get outputs(): SimOutputs {
    return this.current!.outputs;
  }

  applySettings(settings: Readonly<Settings>, _changed: ReadonlySet<SettingKey>): void {
    this.settings = { ...settings };
    this.settingsChanged = true;
  }

  setBudget(budget: SimBudget): void {
    this.iterations = Math.min(MAX_ITERATIONS, Math.max(1, Math.round(budget.fabricIterations)));
    this.maxParticles = budget.maxLiveParticles;
  }

  dispatch(command: SimCommand): void {
    if (this.disposed) return;
    // A command must not overtake the pointer input that was given before it.
    if (this.samples.length > 0) this.held.push(command);
    else this.post({ type: 'command', command });
  }

  step(input: FrameInput): void {
    if (this.disposed) return;
    for (const hit of this.pendingHits.splice(0)) this.emit('pointerHit', hit);
    const due = this.clock.advance(input.deltaSeconds, input.timeScale);
    this.ticks = input.timeScale === 0 ? 0 : Math.min(MAX_TICKS_PER_FRAME, this.ticks + due);
    this.seconds += Math.max(0, input.deltaSeconds);
    for (const sample of input.pointers) this.queue(sample);

    this.sinceStats += Math.max(0, input.deltaSeconds);
    if (this.sinceStats >= STATS_INTERVAL) {
      this.sinceStats = 0;
      this.emit('stats', this.stats);
    }

    const buffers = this.buffers;
    if (!buffers || this.loaded) return;
    this.buffers = null;
    this.framePending = true;
    this.stats = { ...this.stats, ticksLastFrame: this.ticks };
    this.post({
      type: 'frame', buffers, settings: this.settingsChanged ? this.settings : null,
      input: {
        ticks: this.ticks, seconds: this.seconds, timeScale: input.timeScale, gravity: input.gravity,
        cameraForward: input.cameraForward, pointers: this.samples, iterations: this.iterations,
        maxParticles: this.maxParticles,
      },
    }, transferablesOf(buffers));
    for (const command of this.held.splice(0)) this.post({ type: 'command', command });
    this.settingsChanged = false;
    this.ticks = 0;
    this.seconds = 0;
    this.samples = [];
  }

  /** Resolves when the worker has answered everything that was sent to it. For tests, never for a frame. */
  idle(): Promise<void> {
    if (this.disposed || (!this.framePending && !this.loaded)) return Promise.resolve();
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  loadObject(object: ObjectMeshData): Promise<void> {
    // One at a time, so that the last call wins.
    const next = this.loading.catch(() => {}).then(() => this.swap(object));
    this.loading = next;
    return next;
  }

  on<K extends keyof SimEvents>(event: K, listener: (payload: SimEvents[K]) => void): () => void {
    const set = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, set.add(listener));
    return () => set.delete(listener);
  }

  async readback(source: ReadbackSource): Promise<Float32Array> {
    await this.idle();
    const { fabric } = this.outputs;
    switch (source) {
      case 'fabric.position': return Float32Array.from(fabric.position.array);
      case 'fabric.normal': return Float32Array.from(fabric.normal.array);
      case 'fabric.strain': return Float32Array.from(fabric.strain.array);
      case 'fabric.cellMap': {
        const { data } = (fabric.cellMap as unknown as { image: { data: Uint8Array } }).image;
        return Float32Array.from(data, (value) => value / 255);
      }
      // The maps go to the main thread one in a frame, so they may be a few frames behind.
      case 'fabric.stainMap': return fromHalf(fabric.stainMap);
      case 'fabric.filmMap': return fromHalf(fabric.filmMap);
      case 'fabric.moistureMap': return fromHalf(fabric.moistureMap);
      case 'objectFilm': {
        const data = (this.outputs.objectFilm.map as Data3DTexture).image.data as Uint8Array;
        return Float32Array.from(data, (value) => value / 255);
      }
      case 'fluid.position': return this.particles(this.outputs.fluid.position.array as Float32Array);
      case 'fluid.axis': return this.particles(this.outputs.fluid.axis.array as Float32Array);
      case 'fluid.velocity': return this.particles(this.outputs.fluid.velocity.array as Float32Array);
      case 'fluid.contact': return this.particles(this.current!.contact);
    }
  }

  /** The live particles of an array. */
  private particles(array: Float32Array): Float32Array {
    return array.slice(0, this.outputs.fluid.count * 4);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.worker.terminate();
    this.loaded?.resolve();
    this.loaded = null;
    this.release();
    this.current?.dispose();
  }

  /** Keeps the samples for the next frame. Of several moves in a row only the last matters, except when they cut. */
  private queue(sample: PointerSample): void {
    const last = this.samples.findLast((other) => other.pointerId === sample.pointerId);
    const repeated = last && last.phase === sample.phase && (sample.phase === 'move' || sample.phase === 'hover')
      && last.tool === sample.tool && sample.tool !== 'cut';
    if (repeated) this.samples[this.samples.indexOf(last)] = sample;
    else this.samples.push(sample);
  }

  private post(message: ToWorker, transfer: ArrayBuffer[] = []): void {
    this.worker.postMessage(message, transfer);
  }

  private async swap(object: ObjectMeshData): Promise<void> {
    const { tier, seed } = this.options;
    const spec = TIER_SPECS[tier];
    const cells = object.topology.kind === 'tube' ? spec.tubeGrid : spec.sleeveGrid;
    const state = await this.host.build({ object, cells, resolution: spec.sdfResolution });
    if (this.disposed) return;
    // A worker that has failed never answers.
    if (this.dead) throw this.dead;
    await new Promise<void>((resolve, reject) => {
      this.loaded = { grid: state.grid, resolve, reject };
      this.post({ type: 'load', state, settings: this.settings, tier, seed });
      this.settingsChanged = false;
    });
  }

  private receive(message: FromWorker): void {
    if (this.disposed) return;
    if (message.type === 'failed') this.fail(message.message, message.during);
    else if (message.type === 'loaded') this.adopt(message.buffers);
    else this.take(message.result, message.written, message.buffers);
  }

  private adopt(buffers: FrameBuffers): void {
    const load = this.loaded;
    if (!load) return;
    const old = this.current;
    const made = createOutputs(load.grid, this.options.tier, (old?.outputs.generation ?? 0) + 1);
    made.apply(buffers, 0, 0);
    this.nozzle = null;
    this.current = made;
    this.buffers = buffers;
    this.loaded = null;
    this.samples = [];
    this.held = [];
    this.pendingHits = [];
    this.stats = { ...this.stats, tornCells: 0, liveParticles: 0 };
    if (old) {
      // The stage lets go of the old attributes when it binds the new ones, so they are disposed only after that.
      this.emit('outputsChanged', made.outputs);
      this.emit('undoDepth', 0);
      old.dispose();
    }
    load.resolve();
    this.release();
  }

  private take(result: WorldResult, written: number, buffers: FrameBuffers): void {
    if (result.changed) this.current!.apply(buffers, result.liveParticles, written);
    this.nozzle = result.nozzle;
    this.buffers = buffers;
    this.framePending = false;
    this.stats = { ...this.stats, tornCells: result.tornCells, liveParticles: result.liveParticles };
    this.pendingHits.push(...result.hits);
    if (result.torn) this.emit('tear', result.torn);
    if (result.depth !== undefined) this.emit('undoDepth', result.depth);
    if (result.unstable) this.emit('error', { code: 'unstable', message: 'The simulation became unstable', fatal: false });
    this.release();
  }

  private die(message: string): void {
    this.dead = new Error(message);
    this.fail(message, 'load');
  }

  /** Only a failed load ends the load that waits. */
  private fail(message: string, during: ToWorker['type']): void {
    const load = during === 'load' ? this.loaded : null;
    if (load) this.loaded = null;
    // A failed command does not cost a frame.
    if (during !== 'command') this.framePending = false;
    if (load) load.reject(new Error(message));
    else this.emit('error', { code: 'unstable', message, fatal: true });
    this.release();
  }

  private release(): void {
    if (!this.disposed && (this.framePending || this.loaded)) return;
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  private emit<K extends keyof SimEvents>(event: K, payload: SimEvents[K]): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (payload: SimEvents[K]) => void)(payload);
  }
}
