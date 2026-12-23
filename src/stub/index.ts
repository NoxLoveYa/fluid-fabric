// A stand-in for the simulation, described in docs/CONTRACTS-SIMULATION.md, "Stub simulation". No physics accuracy.

import { Vector3 } from 'three/webgpu';
import type { ObjectMeshData } from '../contracts/geometry';
import { MAX_TICKS_PER_FRAME, TICK_RATE } from '../contracts/quality';
import { FLUID_IDS, type SettingKey, type Settings } from '../contracts/settings';
import type {
  FrameInput, PointerHit, PointerSample, ReadbackSource, SimBudget, SimCapabilities, SimCommand, SimError, SimErrorCode,
  SimEvents, SimGpuMs, SimOutputs, SimStats, Simulation, SimulationFactory, SimulationOptions, Vec3,
} from '../contracts/simulation';
import { raycast, StubFabric, type FabricHit, type Pull } from './fabric';
import { StubMaps, VOLUME_HALF_EXTENT } from './maps';
import { MAX_PARTICLES, StubParticles, surfaceBelow, type Nozzle } from './particles';
import { createRandom } from './random';
import { StubThreads } from './threads';

const MAX_UNDO = 8;
const STATS_INTERVAL = 0.25;
const DRY_EVERY_TICKS = 12;
const TEAR_DISTANCE = 0.6;
const MAX_PULL = 1.2;
/** Pinched fabric rises toward the viewer by this share of the drag, so that it clears the object. */
const PINCH_LIFT = 0.6;
const FATAL_ERRORS: Readonly<Record<SimErrorCode, boolean>> = {
  'device-lost': true, 'out-of-memory': true, shader: true, unstable: false,
};

/** The cells before the first tear of one stroke. */
interface UndoStep {
  readonly cells: Uint8Array;
}

/** A pointer that is held down. */
interface Held {
  sample: PointerSample;
  hit: FabricHit | null;
  /** The fabric point that `grab` picked, and the direction that its drag plane faces. */
  readonly grabbed: { readonly u: number; readonly v: number; readonly point: Vector3; readonly facing: Vector3 } | null;
  pull: Vector3 | null;
  undoStep: UndoStep | null;
}

export const createStubSimulation: SimulationFactory = async (options) => new StubSimulation(options);

class StubSimulation implements Simulation {
  readonly kind = 'stub';
  readonly capabilities: SimCapabilities = {
    tools: new Set(['pour', 'grab', 'poke', 'cut', 'blow', 'wipe']),
    tearing: true, undoTear: true, strings: true, looseThreads: true,
  };
  outputs!: SimOutputs;
  stats: SimStats;
  nozzle: Nozzle | null = null;

  private object!: ObjectMeshData;
  private fabric!: StubFabric;
  private maps!: StubMaps;
  private particles!: StubParticles;
  private threads!: StubThreads;
  private settings: Readonly<Settings>;
  private maxLive = MAX_PARTICLES;
  private readonly random: () => number;
  private readonly gpuMs: SimGpuMs | null;
  private pendingError: SimError | null;
  private pendingHits: PointerHit[] = [];
  private readonly held = new Map<number, Held>();
  private undoSteps: UndoStep[] = [];
  private readonly listeners = new Map<keyof SimEvents, Set<(payload: never) => void>>();
  private unusedTime = 0;
  private sinceStats = 0;
  private tickIndex = 0;

  constructor(options: SimulationOptions) {
    // The factory has no option for these two, so the stub reads the address itself. There is none in unit tests.
    const parameters = new URLSearchParams(globalThis.location?.search);
    this.gpuMs = constantTiming(parameters.get('simMs'));
    this.pendingError = requestedError(parameters.get('simError'));
    this.settings = { ...options.settings };
    this.random = createRandom(options.seed);
    this.build(options.object, 1);
    this.stats = { liveParticles: 0, tornCells: 0, ticksLastFrame: 0, gpuMsPerTick: this.gpuMs };
  }

  applySettings(settings: Readonly<Settings>, _changed: ReadonlySet<SettingKey>): void {
    this.settings = { ...settings };
  }

  setBudget(budget: SimBudget): void {
    this.maxLive = Math.min(MAX_PARTICLES, budget.maxLiveParticles);
    this.particles.maxLive = this.maxLive;
  }

  dispatch(command: SimCommand): void {
    if (command.type === 'undoTear') {
      this.undoTear();
      return;
    }
    const { scope } = command;
    if (scope === 'all' || scope === 'fluid') this.particles.clear();
    if (scope === 'all' || scope === 'stains') this.maps.clear();
    if (scope === 'all' || scope === 'fabric') {
      this.held.clear();
      this.fabric.settle();
      this.fabric.restoreCells(null);
      this.threads.remove();
      this.undoSteps = [];
      this.emit('undoDepth', 0);
    }
  }

  step(input: FrameInput): void {
    for (const hit of this.pendingHits.splice(0)) this.emit('pointerHit', hit);
    if (this.pendingError) {
      const error = this.pendingError;
      this.pendingError = null;
      this.emit('error', error);
    }

    const paused = input.timeScale === 0;
    this.nozzle = null;
    for (const sample of input.pointers) this.handlePointer(sample, new Vector3(...input.cameraForward), paused);

    const delta = Math.min(0.05, Math.max(0, input.deltaSeconds));
    this.unusedTime += delta;
    // The small addition keeps 1/60 s at exactly two ticks in spite of rounding.
    const due = Math.floor(this.unusedTime * TICK_RATE + 1e-6);
    this.unusedTime = Math.max(0, this.unusedTime - due / TICK_RATE);
    const ticks = paused ? 0 : Math.min(MAX_TICKS_PER_FRAME, due);
    for (let i = 0; i < ticks; i++) this.tick(input.timeScale / TICK_RATE, new Vector3(...input.gravity));

    this.particles.write((fluid) => this.settings[`fluid.${FLUID_IDS[fluid]!}.stringiness`]);
    this.threads.write();
    this.maps.commit();

    this.stats = {
      liveParticles: this.particles.fluid.count,
      tornCells: this.fabric.cells.reduce((torn, alive) => torn + 1 - alive, 0),
      ticksLastFrame: ticks,
      gpuMsPerTick: this.gpuMs,
    };
    this.sinceStats += delta;
    if (this.sinceStats >= STATS_INTERVAL) {
      this.sinceStats = 0;
      this.emit('stats', this.stats);
    }
  }

  async loadObject(object: ObjectMeshData): Promise<void> {
    const old = this.maps;
    this.held.clear();
    this.undoSteps = [];
    this.nozzle = null;
    this.build(object, this.outputs.generation + 1);
    this.emit('outputsChanged', this.outputs);
    this.emit('undoDepth', 0);
    old.dispose();
  }

  on<K extends keyof SimEvents>(event: K, listener: (payload: SimEvents[K]) => void): () => void {
    const set = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, set.add(listener));
    return () => set.delete(listener);
  }

  async readback(source: ReadbackSource): Promise<Float32Array> {
    const { fabric, maps, particles: { fluid } } = this;
    const live = (attribute: { array: ArrayLike<number> }) => Float32Array.from(attribute.array).slice(0, fluid.count * 4);
    const bytes = (data: ArrayLike<number>) => Float32Array.from(data, (value) => value / 255);
    switch (source) {
      case 'fabric.position': return Float32Array.from(fabric.position.array);
      case 'fabric.normal': return Float32Array.from(fabric.normal.array);
      case 'fabric.strain': return Float32Array.from(fabric.strain.array);
      case 'fabric.cellMap': return bytes(fabric.cellMap.image.data as Uint8Array);
      case 'fabric.stainMap': return maps.stain.values.slice();
      case 'fabric.filmMap': return maps.film.values.slice();
      case 'fabric.moistureMap': return maps.moisture.values.slice();
      case 'fluid.position': return live(fluid.position);
      case 'fluid.axis': return live(fluid.axis);
      case 'fluid.velocity': return live(fluid.velocity);
      case 'fluid.contact': return this.particles.contacts();
      case 'objectFilm': return bytes(maps.volume.image.data as Uint8Array);
    }
  }

  dispose(): void {
    this.maps.dispose();
    this.fabric.cellMap.dispose();
    this.listeners.clear();
  }

  private build(object: ObjectMeshData, generation: number): void {
    this.fabric?.cellMap.dispose();
    this.object = object;
    this.fabric = new StubFabric(object);
    this.maps = new StubMaps(this.fabric.grid);
    this.particles = new StubParticles(this.fabric, this.maps, this.random);
    this.particles.maxLive = this.maxLive;
    this.threads = new StubThreads(this.fabric, this.random);
    const { fabric, maps } = this;
    const { cells, closedV, uvWorldSize, vertexCount } = fabric.grid;
    this.outputs = {
      generation,
      tier: 'lite',
      fabric: {
        cells, closedV, uvWorldSize, vertexCount, index: fabric.index, gridUv: fabric.gridUv, position: fabric.position,
        normal: fabric.normal, tangent: fabric.tangent, strain: fabric.strain, cellMap: fabric.cellMap,
        stainMap: maps.stain.texture, filmMap: maps.film.texture, moistureMap: maps.moisture.texture,
      },
      fluid: this.particles.fluid,
      strings: this.particles.strings,
      threads: this.threads.outputs,
      objectFilm: { map: maps.volume, halfExtent: VOLUME_HALF_EXTENT },
    };
  }

  private tick(dt: number, gravity: Vector3): void {
    this.fabric.tick(dt, [...this.held.values()].flatMap((held) => this.pullOf(held)));
    for (const held of this.held.values()) {
      const length = held.pull?.length() ?? 0;
      if (held.grabbed && length > TEAR_DISTANCE) {
        this.tear(held, held.grabbed.u, held.grabbed.v, 0.03 + 0.25 * (length - TEAR_DISTANCE));
      }
    }
    const down = gravity.lengthSq() > 0 ? gravity.clone().normalize() : new Vector3(0, -1, 0);
    if (this.nozzle) this.particles.emit(this.nozzle, this.settings, down, dt);
    this.particles.tick(dt, this.tickIndex, this.settings, (position) => this.accelerationAt(position, gravity));
    this.threads.tick(dt, gravity);
    if (this.tickIndex % DRY_EVERY_TICKS === 0) {
      // shortcut: all fluid dries at the speed of the selected one, because the maps do not store the fluid.
      const halfLife = 120 * (4 / 120) ** this.settings[`fluid.${this.settings['pour.fluid']}.dryingSpeed`];
      this.maps.dry(0.5 ** ((DRY_EVERY_TICKS * dt) / halfLife));
    }
    this.tickIndex++;
  }

  private handlePointer(sample: PointerSample, cameraForward: Vector3, paused: boolean): void {
    const hit = this.fabric.pick(sample.origin, sample.direction);
    this.pendingHits.push(this.pointerHit(sample, hit));
    if (sample.phase === 'hover') return;
    if (sample.phase === 'up' || sample.phase === 'cancel') {
      this.held.delete(sample.pointerId);
      return;
    }

    let held = this.held.get(sample.pointerId);
    const previous = held?.sample ?? sample;
    if (sample.phase === 'down') {
      const grabbed = sample.tool === 'grab' && hit
        ? { u: hit.u, v: hit.v, point: hit.position, facing: cameraForward }
        : null;
      held = { sample, hit, grabbed, pull: null, undoStep: null };
      this.held.set(sample.pointerId, held);
    }
    // A move without a down belongs to a pointer that a reset has let go.
    if (!held) return;
    held.sample = sample;
    held.hit = hit;

    if (held.grabbed) held.pull = dragOffset(sample, held.grabbed.point, held.grabbed.facing);
    if (sample.tool === 'pour') {
      this.nozzle = this.findNozzle(sample, hit);
    }
    if (paused) return;
    if (sample.tool === 'cut') this.cut(held, previous);
    if (sample.tool === 'wipe' && hit) {
      const radius = this.settings['tool.radius'];
      this.maps.wipe(hit.u, hit.v, radius);
      this.maps.stampVolume(hit.position, radius, null, 1);
      this.particles.removeNear(hit.position, radius);
    }
  }

  private pointerHit(sample: PointerSample, onFabric: FabricHit | null): PointerHit {
    const { positions, normals, indices } = this.object;
    const onObject = raycast(positions, 3, indices, sample.origin, sample.direction);
    const { pointerId } = sample;
    if (onFabric && (!onObject || onFabric.distance <= onObject.distance)) {
      return { pointerId, target: 'fabric', position: onFabric.position.toArray(), normal: onFabric.normal.toArray() };
    }
    if (onObject) {
      const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromArray(normals, indices[onObject.triangle * 3 + k]! * 3));
      const normal = a!.multiplyScalar(1 - onObject.b - onObject.c)
        .addScaledVector(b!, onObject.b).addScaledVector(c!, onObject.c).normalize();
      return { pointerId, target: 'object', position: onObject.position.toArray(), normal: normal.toArray() };
    }
    const direction = new Vector3(...sample.direction);
    const position = nearestToOrigin(sample).toArray();
    return { pointerId, target: 'none', position, normal: direction.negate().toArray() };
  }

  private pullOf({ sample, hit, grabbed, pull }: Held): Pull[] {
    if (grabbed && pull) {
      const width = 0.14 + 0.14 * this.settings['fabric.stretch'];
      const weight = (d: number) => 0.7 * Math.exp(-((d / width) ** 2)) + 0.3 * Math.exp(-d / (0.4 * width));
      const lift = new Vector3(...sample.direction).multiplyScalar(-PINCH_LIFT * pull.length());
      return [{ u: grabbed.u, v: grabbed.v, offset: lift.add(pull), weight }];
    }
    if (sample.tool === 'poke' && hit) {
      const radius = this.settings['tool.radius'];
      const offset = new Vector3(...sample.direction).multiplyScalar(radius * this.settings['tool.strength']);
      return [{ u: hit.u, v: hit.v, offset, weight: (d) => Math.exp(-((d / radius) ** 2)) }];
    }
    return [];
  }

  /** Clears the cells between two samples. The rays between them are close enough to leave no gap. */
  private cut(held: Held, previous: PointerSample): void {
    const { sample } = held;
    const from = new Vector3(...previous.direction);
    const to = new Vector3(...sample.direction);
    const origin = new Vector3(...sample.origin);
    const steps = Math.min(32, Math.max(1, Math.ceil((from.distanceTo(to) * origin.length()) / 0.02)));
    for (let i = 1; i <= steps; i++) {
      const direction = from.clone().lerp(to, i / steps).normalize().toArray();
      const hit = this.fabric.pick(sample.origin, direction);
      if (hit) this.tear(held, hit.u, hit.v, 0.3 * this.settings['tool.radius']);
    }
  }

  private tear(held: Held, u: number, v: number, radius: number): void {
    const before = held.undoStep ? null : this.fabric.cells.slice();
    const torn = this.fabric.tearAround(u, v, radius);
    if (torn.length === 0) return;
    if (before) {
      held.undoStep = { cells: before };
      this.undoSteps = [...this.undoSteps, held.undoStep].slice(-MAX_UNDO);
      this.emit('undoDepth', this.undoSteps.length);
    }
    this.threads.spawn(torn, held.undoStep!);
    this.emit('tear', { cells: torn.length, position: this.fabric.cellCentre(torn[0]!).toArray() });
  }

  private undoTear(): void {
    const step = this.undoSteps.pop();
    if (!step) return;
    this.fabric.restoreCells(step.cells);
    this.threads.remove(step);
    // A stroke that is still held would tear the same place again at once.
    for (const [id, held] of this.held) if (held.undoStep === step) this.held.delete(id);
    this.emit('undoDepth', this.undoSteps.length);
  }

  private accelerationAt(position: Vector3, gravity: Vector3): Vector3 {
    const total = gravity.clone();
    for (const { sample } of this.held.values()) {
      if (sample.tool !== 'blow') continue;
      const direction = new Vector3(...sample.direction);
      const away = position.clone().sub(new Vector3(...sample.origin));
      const along = away.dot(direction);
      const width = this.settings['tool.radius'] + 0.1 * along;
      const share = Math.exp(-((away.addScaledVector(direction, -along).length() / width) ** 2));
      if (along > 0) total.addScaledVector(direction, 60 * this.settings['tool.strength'] * share);
    }
    return total;
  }

  /**
   * Beside the fabric, the point on the ray from which the drop is closest to the pour height. On the fabric, a point
   * just in front of it with the stream aimed along the ray, because a vertical drop would miss the place.
   */
  private findNozzle(sample: PointerSample, hit: FabricHit | null): Nozzle {
    const fluid = this.settings['pour.fluid'];
    const direction = new Vector3(...sample.direction);
    if (hit) return { position: hit.position.clone().addScaledVector(direction, -0.04).toArray(), fluid, aim: direction };
    const height = this.settings['pour.height'];
    const middle = nearestToOrigin(sample);
    let best = middle;
    let error = Infinity;
    for (let i = -20; i <= 20; i++) {
      const point = middle.clone().addScaledVector(direction, i * 0.06);
      const top = surfaceBelow(this.fabric, point);
      if (top === null || Math.abs(point.y - top - height) >= error) continue;
      error = Math.abs(point.y - top - height);
      best = point;
    }
    return { position: best.toArray(), fluid, aim: null };
  }
  private emit<K extends keyof SimEvents>(event: K, payload: SimEvents[K]): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (payload: SimEvents[K]) => void)(payload);
  }
}

function nearestToOrigin({ origin, direction }: { origin: Vec3; direction: Vec3 }): Vector3 {
  const [o, d] = [new Vector3(...origin), new Vector3(...direction)];
  return o.addScaledVector(d, Math.max(0, -o.dot(d)));
}

/** From the grabbed point to the pointer, on the plane through the grabbed point that faces the camera. */
function dragOffset({ origin, direction }: PointerSample, point: Vector3, facing: Vector3): Vector3 {
  const o = new Vector3(...origin);
  const d = new Vector3(...direction);
  const distance = point.clone().sub(o).dot(facing) / d.dot(facing);
  return o.addScaledVector(d, distance).sub(point).clampLength(0, MAX_PULL);
}

function constantTiming(value: string | null): SimGpuMs | null {
  const total = Number(value);
  if (value === null || !(total >= 0)) return null;
  return { total, fabric: total * 0.2, fluid: total * 0.5, coupling: total * 0.13, maps: total * 0.1, output: total * 0.07 };
}

function requestedError(value: string | null): SimError | null {
  if (value === null || !Object.hasOwn(FATAL_ERRORS, value)) return null;
  const code = value as SimErrorCode;
  return { code, message: `Requested with simError=${code}`, fatal: FATAL_ERRORS[code] };
}
