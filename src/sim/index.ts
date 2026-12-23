// The WebGPU simulation. The fluid, the coupling, the stains and tearing are still to come (parts S3 to S6): their
// outputs are empty, and their tools and commands do nothing.

import { StorageInstancedBufferAttribute } from 'three/webgpu';
import type { ObjectMeshData } from '../contracts/geometry';
import { TIER_SPECS, type TierSpec } from '../contracts/quality';
import type { SettingKey, Settings, TierId } from '../contracts/settings';
import type {
  FrameInput, ReadbackSource, SimBudget, SimCapabilities, SimCommand, SimEvents, SimGpuMs, SimOutputs, SimStats,
  Simulation, SimulationFactory, SimulationOptions,
} from '../contracts/simulation';
import { buildRestState } from '../geometry/restState';
import { HALF_EXTENT } from '../geometry/distanceField';
import { GpuPool, KernelFactory } from '../gpu/kernel';
import { readBuffer, readTexture } from '../gpu/readback';
import { sharedTexture, type SharedTexture } from '../gpu/threeBridge';
import { PassTimer, type FrameTime } from '../gpu/timing';
import { compileFabricModules, createFabric, type Fabric, type FabricContext } from './fabric/fabric';
import { MAX_RAYS } from './fabric/picking';
import { pointerHit } from './fabric/pointerHit';
import { FABRIC_TOOLS, FabricTools } from './fabric/tools';
import { innerStep, recordFrame, TickClock } from './frame';

const STATS_INTERVAL = 0.25;
/** Ticks that a new fabric runs without anchors before its shape becomes the rest shape. */
const SETTLE_TICKS = 960;
const SETTLE_TICKS_PER_SUBMIT = 30;
/** More vertices than this put back by the NaN guard within one second raise 'unstable'. */
const UNSTABLE_LIMIT = 100;
const MAX_ITERATIONS = 8;

export const createSimulation: SimulationFactory = async (options) => GpuSimulation.create(options);

class GpuSimulation implements Simulation {
  readonly kind = 'gpu';
  readonly capabilities: SimCapabilities = {
    tools: FABRIC_TOOLS, tearing: false, undoTear: false, strings: false, looseThreads: false,
  };
  readonly nozzle = null;
  outputs!: SimOutputs;
  stats: SimStats = { liveParticles: 0, tornCells: 0, ticksLastFrame: 0, gpuMsPerTick: null };

  private fabric!: Fabric;
  private settings: Readonly<Settings>;
  private iterations: number;
  private previousInner: number;
  private refresh = false;
  private gpuMs: SimGpuMs | null = null;
  private sinceStats = 0;
  private readonly badInIntervals: number[] = [];
  private badSeen = 0;
  private disposed = false;
  private loading: Promise<void> = Promise.resolve();
  private pendingHits: SimEvents['pointerHit'][] = [];
  private readonly listeners = new Map<keyof SimEvents, Set<(payload: never) => void>>();
  private readonly clock = new TickClock();
  private readonly tools = new FabricTools();
  private readonly timer: PassTimer;
  private readonly empty: ReturnType<typeof createEmptyFluid>;

  static async create(options: SimulationOptions): Promise<Simulation> {
    const { renderer, device } = options.context;
    if (!device) throw new Error('The WebGPU simulation needs a WebGPU device');
    const spec = TIER_SPECS[options.tier];
    const pool = new GpuPool(device);
    const context: FabricContext = {
      renderer, pool, factory: new KernelFactory(device), modules: await compileFabricModules(device), tier: spec,
    };
    const simulation = new GpuSimulation(device, context, options.tier, spec, options.settings);
    await simulation.swap(options.object);
    return simulation;
  }

  private constructor(
    private readonly device: GPUDevice,
    private readonly context: FabricContext,
    private readonly tier: TierId,
    private readonly spec: TierSpec,
    settings: Readonly<Settings>,
  ) {
    this.settings = { ...settings };
    this.iterations = spec.fabricIterations;
    this.previousInner = innerStep(1, spec.substepsPerTick, spec.fabricIterations);
    this.timer = new PassTimer(device);
    this.empty = createEmptyFluid(context.pool);
    void device.lost.then(({ reason, message }) => {
      if (!this.disposed && reason !== 'destroyed') this.emit('error', { code: 'device-lost', message, fatal: true });
    });
  }

  /** Buffers on the GPU that the simulation holds now. */
  get liveBuffers(): number {
    return this.context.pool.liveBuffers;
  }

  applySettings(settings: Readonly<Settings>, _changed: ReadonlySet<SettingKey>): void {
    this.settings = { ...settings };
  }

  setBudget(budget: SimBudget): void {
    this.iterations = Math.min(MAX_ITERATIONS, Math.max(1, Math.round(budget.fabricIterations)));
  }

  dispatch(command: SimCommand): void {
    // Tears belong to part S6, fluid to S3 and stains to S5.
    if (this.disposed || command.type !== 'reset' || (command.scope !== 'all' && command.scope !== 'fabric')) return;
    this.tools.clear();
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    this.fabric.restore(pass);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    this.refresh = true;
    this.emit('undoDepth', 0);
  }

  step(input: FrameInput): void {
    if (this.disposed) return;
    for (const hit of this.pendingHits.splice(0)) this.emit('pointerHit', hit);

    const { fabric, device, timer } = this;
    this.tools.handle(input.pointers, input.cameraForward);
    const ticks = this.clock.advance(input.deltaSeconds, input.timeScale);
    const substeps = this.spec.substepsPerTick;
    const inner = ticks > 0 ? innerStep(input.timeScale, substeps, this.iterations) : this.previousInner;
    const rescale = inner !== this.previousInner;

    device.pushErrorScope('validation');
    fabric.writeStep({
      inner, iterations: this.iterations, particleSpacing: this.spec.particleSpacing, gravity: input.gravity,
      stretch: this.settings['fabric.stretch'], velocityRatio: inner / this.previousInner,
      released: this.tools.freeFor(ticks * substeps * this.iterations * inner),
    }, this.tools.uniforms(this.settings));
    this.previousInner = inner;

    const encoder = device.createCommandEncoder();
    recordFrame(encoder, timer, fabric, { ticks, substeps, iterations: this.iterations, rescale, refresh: this.refresh });
    this.refresh = false;

    const requests = this.tools.takeRequests(MAX_RAYS);
    const readPick = requests.length > 0
      ? fabric.picker.record(requests.map((r) => r.ray), encoder, () => timer.pass(encoder, 'fabric'))
      : null;
    if (!readPick) this.tools.putBack(requests);

    const readTime = timer.finish(encoder);
    device.queue.submit([encoder.finish()]);
    void device.popErrorScope().then((error) => {
      if (error && !this.disposed) this.emit('error', { code: 'shader', message: error.message, fatal: true });
    });

    void readTime().then((time) => {
      if (time && ticks > 0) this.gpuMs = perTick(time, ticks);
    });
    void readPick?.().then((hits) => {
      if (this.disposed || fabric !== this.fabric) return;
      requests.forEach((request, i) => {
        if (request.purpose === 'hit') this.pendingHits.push(pointerHit(request.pointerId, request.ray, hits[i]!, fabric.field));
        else this.tools.answer(request, hits[i]!);
      });
    });

    this.stats = { liveParticles: 0, tornCells: 0, ticksLastFrame: ticks, gpuMsPerTick: this.gpuMs };
    this.sinceStats += Math.max(0, input.deltaSeconds);
    if (this.sinceStats >= STATS_INTERVAL) {
      this.sinceStats = 0;
      this.emit('stats', this.stats);
      void this.watchGuard(fabric);
    }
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
    const { buffers, textures } = this.fabric;
    const floats = async (buffer: GPUBuffer) => new Float32Array(await readBuffer(this.device, buffer));
    switch (source) {
      case 'fabric.position': return floats(buffers.position);
      case 'fabric.normal': return floats(buffers.normal);
      case 'fabric.strain': return floats(buffers.strain);
      case 'fabric.cellMap': return readTexture(this.device, textures.cellMap);
      case 'fabric.stainMap': return readTexture(this.device, textures.stainMap);
      case 'fabric.filmMap': return readTexture(this.device, textures.filmMap);
      case 'fabric.moistureMap': return readTexture(this.device, textures.moistureMap);
      case 'objectFilm': return readTexture(this.device, this.empty.film.gpu);
      case 'fluid.position':
      case 'fluid.axis':
      case 'fluid.velocity':
      case 'fluid.contact': return new Float32Array(0);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.tools.clear();
    this.fabric.destroy();
    this.context.pool.destroy();
    this.timer.destroy();
  }

  /** Builds the fabric of an object, lets it settle, and replaces the present one with it. */
  private async swap(object: ObjectMeshData): Promise<void> {
    const cells = object.topology.kind === 'tube' ? this.spec.tubeGrid : this.spec.sleeveGrid;
    const state = await buildRestState({ object, cells, resolution: this.spec.sdfResolution });
    if (this.disposed) return;

    this.device.pushErrorScope('out-of-memory');
    const [made] = await Promise.allSettled([createFabric(this.context, state)]);
    const full = await this.device.popErrorScope();
    if (made.status === 'rejected') throw made.reason;
    const fabric = made.value;
    if (full) {
      fabric.destroy();
      throw new Error(`Out of graphics memory: ${full.message}`);
    }
    this.settle(fabric);
    await this.device.queue.onSubmittedWorkDone();
    if (this.disposed) {
      fabric.destroy();
      return;
    }

    const old = this.fabric as Fabric | undefined;
    this.fabric = fabric;
    this.tools.clear();
    this.pendingHits = [];
    this.badSeen = 0;
    this.badInIntervals.length = 0;
    this.outputs = {
      generation: (this.outputs?.generation ?? 0) + 1,
      tier: this.tier,
      fabric: fabric.outputs,
      fluid: this.empty.fluid,
      strings: this.empty.strings,
      threads: this.empty.threads,
      objectFilm: { map: this.empty.film.texture, halfExtent: HALF_EXTENT },
    };
    if (!old) return;
    // The stage lets go of the old attributes when it binds the new ones, so they are destroyed only after that.
    this.emit('outputsChanged', this.outputs);
    this.emit('undoDepth', 0);
    old.destroy();
  }

  private settle(fabric: Fabric): void {
    const substeps = this.spec.substepsPerTick;
    const iterations = this.iterations;
    const gravity = this.settings['world.gravity'];
    fabric.writeStep({
      inner: innerStep(1, substeps, iterations), iterations, particleSpacing: this.spec.particleSpacing,
      gravity: [0, -gravity, 0], stretch: this.settings['fabric.stretch'], velocityRatio: 1, settling: true,
    }, []);
    const submit = (record: (pass: GPUComputePassEncoder) => void) => {
      const encoder = this.device.createCommandEncoder();
      const pass = encoder.beginComputePass({ label: 'settle' });
      record(pass);
      pass.end();
      this.device.queue.submit([encoder.finish()]);
    };
    for (let done = 0; done < SETTLE_TICKS; done += SETTLE_TICKS_PER_SUBMIT) {
      submit((pass) => {
        for (let i = 0; i < SETTLE_TICKS_PER_SUBMIT * substeps; i++) fabric.substep(pass, iterations);
      });
    }
    submit((pass) => {
      fabric.adopt(pass);
      fabric.writeOutputs(pass);
    });
    this.previousInner = innerStep(1, substeps, iterations);
  }

  private async watchGuard(fabric: Fabric): Promise<void> {
    let count: number;
    try {
      count = new Uint32Array(await readBuffer(this.device, fabric.state.bad))[0]!;
    } catch {
      return; // destroyed with its object, or the device is lost
    }
    if (this.disposed || fabric !== this.fabric) return;
    this.badInIntervals.push(count - this.badSeen);
    this.badSeen = count;
    if (this.badInIntervals.length > 1 / STATS_INTERVAL) this.badInIntervals.shift();
    if (this.badInIntervals.reduce((sum, n) => sum + n, 0) <= UNSTABLE_LIMIT) return;
    this.badInIntervals.length = 0;
    this.emit('error', { code: 'unstable', message: 'The fabric simulation became unstable', fatal: false });
  }

  private emit<K extends keyof SimEvents>(event: K, payload: SimEvents[K]): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (payload: SimEvents[K]) => void)(payload);
  }
}

function perTick({ total, parts }: FrameTime, ticks: number): SimGpuMs {
  const of = (label: string) => (parts[label] ?? 0) / ticks;
  return {
    total: total / ticks, fabric: of('fabric'), fluid: of('fluid'), coupling: of('coupling'), maps: of('maps'),
    output: of('output'),
  };
}

/** No particles, strings or threads, and an empty object film, until parts S3, S5 and S6. */
function createEmptyFluid(pool: GpuPool) {
  const vectors = () => {
    const attribute = new StorageInstancedBufferAttribute(1, 4);
    pool.own(() => attribute.dispose());
    return attribute;
  };
  const none = { maxCount: 0, count: 0, drawArgs: null };
  const film: SharedTexture = sharedTexture(pool, { label: 'objectFilm', format: 'rgba8unorm', size: [4, 4, 4] });
  return {
    fluid: { ...none, position: vectors(), axis: vectors(), velocity: vectors() },
    strings: { ...none, a: vectors(), b: vectors() },
    threads: { ...none, a: vectors(), b: vectors() },
    film,
  };
}
