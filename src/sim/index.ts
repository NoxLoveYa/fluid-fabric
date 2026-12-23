// The WebGPU simulation.

import type { ObjectMeshData } from '../contracts/geometry';
import { TIER_SPECS, type TierSpec, TICK_RATE } from '../contracts/quality';
import type { SettingKey, Settings, TierId } from '../contracts/settings';
import type {
  FrameInput, ReadbackSource, SimBudget, SimCapabilities, SimCommand, SimEvents, SimGpuMs, SimOutputs, SimStats,
  Simulation, SimulationFactory, SimulationOptions, Vec3,
} from '../contracts/simulation';
import { buildRestState, type RestState } from '../geometry/restState';
import { HALF_EXTENT } from '../geometry/distanceField';
import { GpuPool, KernelFactory } from '../gpu/kernel';
import { readBuffer, readTexture } from '../gpu/readback';
import { PassTimer, type FrameTime } from '../gpu/timing';
import { watchLoss } from './deviceLoss';
import { compileCoupling, createCoupling, type Coupling, type CouplingModules } from './coupling/contact';
import { compileMaps, createMaps, type Maps, type MapsModules } from './coupling/maps/maps';
import { createFieldTexture, type FieldTexture } from './fieldTexture';
import { compileFabricModules, createFabric, type Fabric, type FabricContext } from './fabric/fabric';
import { MAX_RAYS } from './fabric/picking';
import { compileTearingModules, createTearing, type Tearing, type TearingModules } from './fabric/tearing/tearing';
import { pointerHit } from './fabric/pointerHit';
import { FABRIC_TOOLS, FabricTools } from './fabric/tools';
import type { Stream } from './fluid/emission';
import { compileFluidModules, createFluid, kindOf, type Fluid, type FluidModules } from './fluid/fluid';
import { PourAim } from './fluid/nozzle';
import { substepSeconds, type Blow } from './fluid/params';
import { FLUID_TOOLS, FluidPointers } from './fluid/pointers';
import { innerStep, recordFrame, TickClock } from './frame';

const STATS_INTERVAL = 0.25;
/** Ticks that a new fabric runs without anchors before its shape becomes the rest shape. */
const SETTLE_TICKS = 960;
const SETTLE_TICKS_PER_SUBMIT = 30;
/** More vertices and particles than this caught by the NaN guards within one second raise 'unstable'. */
const UNSTABLE_LIMIT = 100;
const MAX_ITERATIONS = 8;

export const createSimulation: SimulationFactory = async (options) => GpuSimulation.create(options);

class GpuSimulation implements Simulation {
  readonly kind = 'gpu';
  readonly capabilities: SimCapabilities = {
    tools: new Set([...FABRIC_TOOLS, ...FLUID_TOOLS]), tearing: true, undoTear: true, strings: true, looseThreads: true,
  };
  nozzle: Simulation['nozzle'] = null;
  outputs!: SimOutputs;
  stats: SimStats = { liveParticles: 0, tornCells: 0, ticksLastFrame: 0, gpuMsPerTick: null };

  private fabric!: Fabric;
  private fluid!: Fluid;
  private sdf!: FieldTexture;
  private coupling!: Coupling;
  private maps!: Maps;
  private tearing!: Tearing;
  private budget: number;
  private settings: Readonly<Settings>;
  private iterations: number;
  private previousInner: number;
  private refresh = false;
  private gpuMs: SimGpuMs | null = null;
  private sinceStats = 0;
  private readonly badInIntervals: number[] = [];
  private badSeen = 0;
  private disposed = false;
  /** Everything that was made for the object that is shown. */
  private objectPool?: GpuPool;
  private readonly unwatch: () => void;
  private loading: Promise<void> = Promise.resolve();
  private pendingHits: SimEvents['pointerHit'][] = [];
  private readonly listeners = new Map<keyof SimEvents, Set<(payload: never) => void>>();
  private readonly clock = new TickClock();
  private readonly tools = new FabricTools();
  private readonly pointers = new FluidPointers();
  private readonly aim = new PourAim();
  private readonly timer: PassTimer;

  static async create(options: SimulationOptions): Promise<Simulation> {
    const { renderer, device } = options.context;
    if (!device) throw new Error('The WebGPU simulation needs a WebGPU device');
    const spec = TIER_SPECS[options.tier];
    const pool = new GpuPool(device);
    // It needs nothing of the graphics device, so it is built while the shaders compile.
    const rest = restOf(spec, options.object);
    rest.catch(() => {}); // swap reports it
    const fluid = compileFluidModules(device);
    const compiling = [
      compileFabricModules(device), fluid, compileCoupling(pool, fluid), compileMaps(device), compileTearingModules(device),
    ] as const;
    // The coupling may make its weave texture after another part has failed; it is destroyed with the others.
    await Promise.allSettled(compiling);
    const [modules, fluidModules, couplingModules, mapsModules, tearingModules] = await Promise.all(compiling)
      .catch((error: unknown) => {
        pool.destroy();
        throw error;
      });
    const context: FabricContext = { renderer, pool, factory: new KernelFactory(device), modules, tier: spec };
    const simulation = new GpuSimulation(
      device, context, fluidModules, couplingModules, mapsModules, tearingModules, options,
    );
    await simulation.swap(options.object, rest).catch((error: unknown) => {
      simulation.unwatch();
      simulation.timer.destroy();
      pool.destroy();
      throw error;
    });
    return simulation;
  }

  private readonly tier: TierId;
  private readonly spec: TierSpec;
  private readonly seed: number;

  private constructor(
    private readonly device: GPUDevice,
    private readonly context: FabricContext,
    private readonly fluidModules: FluidModules,
    private readonly couplingModules: CouplingModules,
    private readonly mapsModules: MapsModules,
    private readonly tearingModules: TearingModules,
    { tier, settings, seed }: SimulationOptions,
  ) {
    const spec = TIER_SPECS[tier];
    this.tier = tier;
    this.spec = spec;
    this.seed = seed;
    this.settings = { ...settings };
    this.budget = spec.maxParticles;
    this.iterations = spec.fabricIterations;
    this.previousInner = innerStep(1, spec.substepsPerTick, spec.fabricIterations);
    this.timer = new PassTimer(device);
    this.unwatch = watchLoss(device, (message) => this.emit('error', { code: 'device-lost', message, fatal: true }));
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
    this.budget = budget.maxLiveParticles;
    if (!this.disposed) this.fluid.setBudget(this.budget);
  }

  dispatch(command: SimCommand): void {
    if (this.disposed) return;
    if (command.type === 'undoTear') {
      if (!this.tearing.undo()) return;
      this.tools.clear();
      this.refresh = true;
      return;
    }
    if (command.scope === 'all' || command.scope === 'stains') this.maps.clear();
    if (command.scope === 'stains') return;
    if (command.scope !== 'fabric') {
      this.pointers.clear();
      this.fluid.clear();
      this.nozzle = null;
    }
    if (command.scope === 'fluid') return;
    this.tools.clear();
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    this.fabric.restore(pass);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    this.tearing.reset();
    this.refresh = true;
    this.emit('undoDepth', 0);
  }

  step(input: FrameInput): void {
    if (this.disposed) return;
    for (const hit of this.pendingHits.splice(0)) this.emit('pointerHit', hit);

    const { fabric, tearing, fluid, coupling, device, timer } = this;
    this.tools.handle(input.pointers, input.cameraForward);
    if (input.pointers.some(({ phase, tool }) => phase === 'down' && FABRIC_TOOLS.has(tool))) tearing.beginStroke();
    this.pointers.handle(input.pointers);
    const ticks = this.clock.advance(input.deltaSeconds, input.timeScale);
    const substeps = this.spec.substepsPerTick;
    const inner = ticks > 0 ? innerStep(input.timeScale, substeps, this.iterations) : this.previousInner;
    const rescale = inner !== this.previousInner;

    device.pushErrorScope('validation');
    const { 'fabric.type': type, 'fabric.tearStrength': strength, 'fabric.netSize': netSize } = this.settings;
    tearing.plan(type, strength, netSize, input.timeScale, input.gravity);
    fabric.writeStep({
      inner, iterations: this.iterations, particleSpacing: this.spec.particleSpacing, gravity: input.gravity,
      stretch: this.settings['fabric.stretch'], velocityRatio: inner / this.previousInner,
      released: this.tools.freeFor(ticks * substeps * this.iterations * inner), tear: tearing.solver(),
    }, this.tools.uniforms(this.settings, (ticks * input.timeScale) / TICK_RATE, ticks * substeps));
    this.previousInner = inner;
    const pour = this.pourStream(input.gravity, input.deltaSeconds);
    this.nozzle = pour && { position: pour.position, fluid: pour.fluid };
    const wipe = this.pointers.brush(fabric.field, this.settings['tool.radius'], ticks);
    fluid.plan({
      substeps: ticks * substeps, dt: substepSeconds(input.timeScale, substeps), gravity: input.gravity,
      settings: this.settings, pour, blow: this.blow(), wipe,
      poke: this.pointers.poke(fabric.field, this.settings['tool.radius'], this.settings['tool.strength']),
    });

    coupling.plan(this.settings, substepSeconds(input.timeScale, substeps), inner);
    this.maps.plan({
      ticks, timeScale: input.timeScale, gravity: input.gravity, settings: this.settings, wipe,
    });

    const encoder = device.createCommandEncoder();
    const { readFluid, readTears } = recordFrame(
      encoder, timer, fabric, tearing, fluid, coupling, this.maps,
      { ticks, substeps, iterations: this.iterations, rescale, refresh: this.refresh },
    );
    this.refresh = false;

    const requests = this.tools.takeRequests(MAX_RAYS);
    const readPick = requests.length > 0
      ? fabric.picker.record(requests.map((r) => r.ray), encoder, () => timer.pass(encoder, 'fabric'))
      : null;
    if (!readPick) this.tools.putBack(requests);

    // A cut that is answered after an undo or a reset belongs to the cloth from before.
    const torn = tearing.epoch;
    const readTime = timer.finish(encoder);
    device.queue.submit([encoder.finish()]);
    void readFluid?.();
    void readTears?.();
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
        else if (request.purpose === 'cut') {
          if (tearing.epoch === torn) tearing.cut(request.stroke!, hits[i]!);
        }
        else this.tools.answer(request, hits[i]!);
      });
    });

    this.stats = { liveParticles: fluid.live, tornCells: tearing.torn, ticksLastFrame: ticks, gpuMsPerTick: this.gpuMs };
    this.sinceStats += Math.max(0, input.deltaSeconds);
    if (this.sinceStats >= STATS_INTERVAL) {
      this.sinceStats = 0;
      this.emit('stats', this.stats);
      void this.watchGuard(fabric, fluid);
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
      case 'objectFilm': return readTexture(this.device, this.maps.objectFilm.gpu);
      case 'fluid.position':
      case 'fluid.axis':
      case 'fluid.velocity':
      case 'fluid.contact': return this.fluid.read(source);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unwatch();
    this.listeners.clear();
    this.tools.clear();
    this.pointers.clear();
    this.maps.destroy();
    this.coupling.destroy();
    this.tearing.destroy();
    this.fabric.destroy();
    this.fluid.destroy();
    this.sdf.destroy();
    this.context.pool.destroy();
    this.timer.destroy();
  }

  /** The stream of the held pour pointer. */
  private pourStream(gravity: Vec3, seconds: number): Stream | null {
    const sample = this.pointers.of('pour');
    if (!sample) {
      this.aim.reset();
      return null;
    }
    const length = Math.hypot(...gravity);
    const down = (length > 0 ? gravity.map((g) => g / length) : [0, -1, 0]) as unknown as Vec3;
    const fluid = this.settings['pour.fluid'];
    const radius = this.settings['pour.radius'];
    const place = this.aim.follow(this.fabric.field, sample, {
      down, gravity: length, height: this.settings['pour.height'], speed: this.settings['pour.speed'], radius,
    }, seconds);
    return { ...place, fluid, kind: kindOf(fluid), radius };
  }

  /** The air of the blow tool pushes the fluid as it pushes the fabric. */
  private blow(): Blow | null {
    const tool = this.tools.uniforms(this.settings).find((each) => each.kind === 'blow');
    return tool ? { origin: tool.centre, direction: tool.vector, radius: tool.radius, strength: tool.strength } : null;
  }

  /** Builds the fabric and the fluid of an object, and replaces the present ones with them. */
  private async swap(object: ObjectMeshData, rest = restOf(this.spec, object)): Promise<void> {
    const state = await rest;
    if (this.disposed) return;

    // One scope for the whole object, so that a failure or a dispose also destroys what a part made before it failed.
    const pool = this.context.pool.scope();
    const context = { ...this.context, pool };
    // Running out of memory is silent unless a scope asks. Each part makes its buffers before it first waits, so its
    // scope holds these and nothing else.
    const scopes: Promise<GPUError | null>[] = [];
    const scoped = <T>(make: () => T): T => {
      this.device.pushErrorScope('out-of-memory');
      try {
        return make();
      } finally {
        scopes.push(this.device.popErrorScope());
      }
    };
    const check = async (parts: readonly PromiseSettledResult<unknown>[]): Promise<void> => {
      const full = (await Promise.all(scopes)).find((error) => error);
      const failed = parts.find((part) => part.status === 'rejected');
      if (!full && !failed) return;
      pool.destroy();
      if (full) throw Object.assign(new Error(`Out of graphics memory: ${full.message}`), { code: 'out-of-memory' });
      throw failed!.reason;
    };

    const [sdf, making, pouring] = scoped(() => {
      const field = createFieldTexture(pool.scope(), state.field);
      return [
        field, createFabric(context, state, field), createFluid({ ...context, modules: this.fluidModules }, field, this.seed),
      ] as const;
    });
    await check(await Promise.allSettled([making, pouring]));
    if (this.disposed) return pool.destroy();
    const [fabric, fluid] = await Promise.all([making, pouring]);

    // The maps read what the coupling finds; the tearing needs neither.
    const joining = scoped(() =>
      createCoupling({ ...context, modules: this.couplingModules, tier: this.spec }, fabric, fluid));
    const soaking = joining.then((coupling) => scoped(() =>
      createMaps({ ...context, modules: this.mapsModules, tier: this.spec }, fabric, fluid, coupling.maps)));
    const ripping = scoped(() => createTearing({ ...context, modules: this.tearingModules }, fabric, this.seed, {
      torn: (event) => this.emit('tear', event),
      depth: (steps) => this.emit('undoDepth', steps),
    }));
    await check(await Promise.allSettled([joining, soaking, ripping]));
    if (this.disposed) return pool.destroy();
    const [coupling, maps, tearing] = await Promise.all([joining, soaking, ripping]);
    this.settle(fabric);
    // A new object waits until it has settled, and the old one stays meanwhile. The first one has nothing to stay, and
    // the renderer is set up while the GPU settles; the queue holds its first frame back until then.
    if (this.fabric) await this.device.queue.onSubmittedWorkDone();
    if (this.disposed) return pool.destroy();
    const old = this.fabric as Fabric | undefined;
    const oldFluid = this.fluid as Fluid | undefined;
    const oldCoupling = this.coupling as Coupling | undefined;
    const oldMaps = this.maps as Maps | undefined;
    const oldTearing = this.tearing as Tearing | undefined;
    const oldSdf = this.sdf as FieldTexture | undefined;
    const oldPool = this.objectPool;
    this.objectPool = pool;
    this.sdf = sdf;
    this.fabric = fabric;
    this.fluid = fluid;
    this.coupling = coupling;
    this.maps = maps;
    this.tearing = tearing;
    this.fluid.setBudget(this.budget);
    this.nozzle = null;
    this.tools.clear();
    this.pointers.clear();
    this.pendingHits = [];
    this.badSeen = 0;
    this.badInIntervals.length = 0;
    this.outputs = {
      generation: (this.outputs?.generation ?? 0) + 1,
      tier: this.tier,
      fabric: fabric.outputs,
      fluid: this.fluid.outputs.fluid,
      strings: this.fluid.outputs.strings,
      threads: tearing.threads,
      objectFilm: { map: maps.objectFilm.texture, halfExtent: HALF_EXTENT },
    };
    if (!old) return;
    // The stage lets go of the old attributes when it binds the new ones, so they are destroyed only after that.
    this.emit('outputsChanged', this.outputs);
    this.emit('undoDepth', 0);
    oldMaps?.destroy();
    oldCoupling?.destroy();
    oldTearing?.destroy();
    old.destroy();
    oldFluid?.destroy();
    oldSdf?.destroy();
    oldPool?.destroy();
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
  }

  private async watchGuard(fabric: Fabric, fluid: Fluid): Promise<void> {
    let count: number;
    try {
      count = new Uint32Array(await readBuffer(this.device, fabric.state.bad))[0]! + fluid.bad;
    } catch {
      return; // destroyed with its object, or the device is lost
    }
    if (this.disposed || fabric !== this.fabric) return;
    this.badInIntervals.push(count - this.badSeen);
    this.badSeen = count;
    if (this.badInIntervals.length > 1 / STATS_INTERVAL) this.badInIntervals.shift();
    if (this.badInIntervals.reduce((sum, n) => sum + n, 0) <= UNSTABLE_LIMIT) return;
    this.badInIntervals.length = 0;
    this.emit('error', { code: 'unstable', message: 'The simulation became unstable', fatal: false });
  }

  private emit<K extends keyof SimEvents>(event: K, payload: SimEvents[K]): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (payload: SimEvents[K]) => void)(payload);
  }
}

function restOf(spec: TierSpec, object: ObjectMeshData): Promise<RestState> {
  const cells = object.topology.kind === 'tube' ? spec.tubeGrid : spec.sleeveGrid;
  return buildRestState({ object, cells, resolution: spec.sdfResolution });
}

function perTick({ total, parts }: FrameTime, ticks: number): SimGpuMs {
  const of = (label: string) => (parts[label] ?? 0) / ticks;
  return {
    total: total / ticks, fabric: of('fabric'), fluid: of('fluid'), coupling: of('coupling'), maps: of('maps'),
    output: of('output'),
  };
}
