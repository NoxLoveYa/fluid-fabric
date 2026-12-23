// One scene of the prototype: emission, the fixed tick loop, the scripted commands and readback.

import { TICKS_PER_FRAME, TIERS, type SceneConfig } from '../config';
import { PassTimer, type FrameTime } from '../gpu/timing';
import { readBuffer } from '../gpu/readback';
import { patchGrid, tubeGrid, type FabricGrid } from '../geometry/fabricGrid';
import { bakeKnotSdf, type Vec3 } from '../geometry/knot';
import { fishnetTile } from '../geometry/weave';
import { commandsAt, type Pour, type ScriptName } from '../script';
import {
  createBuffers, createSdfTexture, createTileTexture, NEIGHBOUR_STRIDE, PARTICLE_CELLS, STEP_BYTES, type SimBuffers,
} from './buffers';
import { createPasses } from './passes';
import { simParams, type SimParams } from './params';

export const PATCH_VERTICES = 48;
export const PATCH_SIZE = 0.6;

export const ALIVE = 64;
export const REACHED_OBJECT = 128;
export const CROSSED = 256;
export const TOUCHED_FABRIC = 1024;

export interface ParticleState {
  /** vec4: position. The fourth value holds flag bits, so read those from `flags`. */
  readonly position: Float32Array;
  readonly flags: Uint32Array;
  /** vec4: velocity, density over rest density. */
  readonly velocity: Float32Array;
}

/**
 * Offsets of the particles of one nozzle layer, in the plane normal to the y axis: a square of four
 * without its corners. A narrow layer makes the stream leave fast, so that falling stretches it less:
 * at 2000 particles per second it starts at 2.1 units/s, and layers stay within reach of each other.
 */
export function discOffsets(spacing: number): Vec3[] {
  const offsets: Vec3[] = [];
  for (const x of [-1.5, -0.5, 0.5, 1.5]) {
    for (const z of [-1.5, -0.5, 0.5, 1.5]) {
      if (Math.hypot(x, z) < 2) offsets.push([x * spacing, 0, z * spacing]);
    }
  }
  return offsets;
}

export class Simulation {
  private script: ScriptName = 'idle';
  private scriptTick = 0;
  private slots = 0;
  private head = 0;
  private travelled = 0;
  emitted = 0;
  emitLimit = Infinity;

  private constructor(
    private readonly device: GPUDevice,
    readonly config: SceneConfig,
    readonly grid: FabricGrid,
    readonly params: SimParams,
    readonly buffers: SimBuffers,
    private readonly textures: { sdf: GPUTexture; tile: GPUTexture },
    private readonly passes: Awaited<ReturnType<typeof createPasses>>,
    private readonly timer: PassTimer,
  ) {}

  static async create(device: GPUDevice, config: SceneConfig): Promise<Simulation> {
    const tier = TIERS[config.tier];
    const grid = config.scene === 'knot' ? tubeGrid(...tier.tubeGrid) : patchGrid(PATCH_VERTICES, PATCH_SIZE);
    const params = simParams(config, grid);
    const buffers = createBuffers(device, grid, tier.maxParticles, TICKS_PER_FRAME * params.substeps);
    device.queue.writeBuffer(buffers.sim, 0, params.uniform);
    const textures = {
      sdf: createSdfTexture(device, config.scene === 'knot' ? bakeKnotSdf(tier.sdfResolution) : undefined),
      tile: createTileTexture(device, fishnetTile()),
    };
    const passes = await createPasses(device, buffers, textures, params, grid.nu * grid.nv);
    const encoder = device.createCommandEncoder();
    passes.normalsOnce(encoder);
    device.queue.submit([encoder.finish()]);
    return new Simulation(device, config, grid, params, buffers, textures, passes, new PassTimer(device));
  }

  get maxParticles(): number {
    return TIERS[this.config.tier].maxParticles;
  }

  get slotCount(): number {
    return this.slots;
  }

  setScript(script: ScriptName, emitLimit = Infinity): void {
    this.script = script;
    this.scriptTick = 0;
    this.travelled = 0;
    this.emitLimit = this.emitted + emitLimit;
  }

  /** Records and submits one 60 Hz frame of two ticks. */
  step(): void {
    const encoder = this.device.createCommandEncoder();
    const { substeps, dtSub } = this.params;
    for (let tick = 0; tick < TICKS_PER_FRAME; tick++) {
      for (let substep = 0; substep < substeps; substep++) {
        const index = tick * substeps + substep;
        const time = this.scriptTick / 120 + substep * dtSub;
        const emitted = this.writeStep(index, time);
        this.passes.substep(encoder, this.timer, index, { slots: this.slots, emitted });
      }
      this.scriptTick++;
    }
    this.passes.outputs(encoder, this.timer, this.slots);
    this.timer.resolve(encoder);
    this.device.queue.submit([encoder.finish()]);
  }

  /** Runs frames and returns the GPU time of each. */
  async timedFrames(count: number): Promise<FrameTime[]> {
    const times: FrameTime[] = [];
    this.timer.enabled = true;
    for (let i = 0; i < count; i++) {
      this.step();
      times.push(await this.timer.read());
    }
    this.timer.enabled = false;
    return times;
  }

  private writeStep(index: number, time: number): number {
    const { pour, grab } = commandsAt(this.script, time);
    const data = new ArrayBuffer(STEP_BYTES);
    const floats = new Float32Array(data);
    const words = new Uint32Array(data);
    const emitted = pour ? this.planEmission(pour, floats, words) : 0;
    if (grab) {
      floats.set([...grab.centre, grab.radius], 12);
      floats.set([...grab.offset, 0], 16);
    }
    words.set([this.slots, 0, 0, 0], 20);
    this.device.queue.writeBuffer(this.buffers.steps[index]!, 0, data);
    return emitted;
  }

  private planEmission(pour: Pour, floats: Float32Array, words: Uint32Array): number {
    const { spacing, dtSub } = this.params;
    const disc = discOffsets(spacing);
    const speed = (pour.rate * spacing) / disc.length;
    this.travelled += speed * dtSub;
    const layers = Math.floor(this.travelled / spacing);
    this.travelled -= layers * spacing;
    const count = Math.max(0, Math.min(layers * disc.length, this.emitLimit - this.emitted));
    if (count === 0) return 0;
    words.set([this.head, count, disc.length, 0], 0);
    floats.set([...pour.origin, speed], 4);
    floats.set([...pour.direction, this.travelled], 8);
    disc.forEach((offset, i) => floats.set([...offset, 0], 24 + i * 4));
    this.head = (this.head + count) % this.maxParticles;
    this.slots = Math.min(this.maxParticles, this.slots + count);
    this.emitted += count;
    return count;
  }

  /** Puts particles at rest at the given points, replacing all fluid. */
  spawn(points: Vec3[]): void {
    this.resetFluid();
    const count = Math.min(points.length, this.maxParticles);
    const position = new ArrayBuffer(count * 16);
    const floats = new Float32Array(position);
    const words = new Uint32Array(position);
    const velocity = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      floats.set(points[i]!, i * 4);
      words[i * 4 + 3] = ALIVE;
      velocity[i * 4 + 3] = 1;
    }
    this.device.queue.writeBuffer(this.buffers.slotPosition, 0, position);
    this.device.queue.writeBuffer(this.buffers.slotVelocity, 0, velocity);
    this.device.queue.writeBuffer(this.buffers.slotNearest, 0, new Uint32Array(count).fill(0xffffffff));
    const axes = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) axes.set([0, 1, 0, 1], i * 4);
    this.device.queue.writeBuffer(this.buffers.axes, 0, axes);
    this.slots = count;
    this.head = count % this.maxParticles;
    this.emitted += count;
  }

  resetFluid(): void {
    const encoder = this.device.createCommandEncoder();
    encoder.clearBuffer(this.buffers.slotPosition);
    encoder.clearBuffer(this.buffers.springs);
    this.device.queue.submit([encoder.finish()]);
    this.slots = 0;
    this.head = 0;
    this.emitted = 0;
    this.emitLimit = Infinity;
  }

  async readParticles(): Promise<ParticleState> {
    const size = Math.max(16, this.slots * 16);
    const [position, velocity] = await Promise.all([
      readBuffer(this.device, this.buffers.slotPosition, size),
      readBuffer(this.device, this.buffers.slotVelocity, size),
    ]);
    const words = new Uint32Array(position);
    const flags = new Uint32Array(this.slots);
    for (let i = 0; i < this.slots; i++) flags[i] = words[i * 4 + 3]!;
    return {
      position: new Float32Array(position).subarray(0, this.slots * 4),
      flags,
      velocity: new Float32Array(velocity).subarray(0, this.slots * 4),
    };
  }

  /** Particles of the last substep, and how many of them filled their neighbour list. */
  async readNeighbourUse(): Promise<{ live: number; full: number }> {
    const ends = new Uint32Array(await readBuffer(this.device, this.buffers.particleCells));
    const live = this.slots === 0 ? 0 : ends[PARTICLE_CELLS - 1]!;
    if (live === 0) return { live, full: 0 };
    // The first row of the lists holds the counts.
    const counts = new Uint32Array(await readBuffer(this.device, this.buffers.neighbours, live * 4));
    let full = 0;
    for (const n of counts) if (n === NEIGHBOUR_STRIDE - 1) full++;
    return { live, full };
  }

  /** vec2u: the eight springs of every used slot, as partner word and rest length bits. */
  async readSprings(): Promise<Uint32Array> {
    return new Uint32Array(await readBuffer(this.device, this.buffers.springs, Math.max(64, this.slots * 64)));
  }

  async readFabric(): Promise<Float32Array> {
    return new Float32Array(await readBuffer(this.device, this.buffers.position));
  }

  /** Particles and vertices that the NaN guards have removed or reset. */
  async readGuards(): Promise<{ particles: number; vertices: number }> {
    const words = new Uint32Array(await readBuffer(this.device, this.buffers.stats));
    return { particles: words[0]!, vertices: words[1]! };
  }

  destroy(): void {
    this.buffers.destroy();
    this.textures.sdf.destroy();
    this.textures.tile.destroy();
    this.timer.destroy();
  }
}
