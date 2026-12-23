// The buffers of the fluid. Particles keep their slot for their whole life; the solver works on a copy in cell order.

import {
  IndirectStorageBufferAttribute, StorageInstancedBufferAttribute, type WebGPURenderer,
} from 'three/webgpu';
import type { TierSpec } from '../../contracts/quality';
import type { ParticleOutputs, SegmentOutputs } from '../../contracts/simulation';
import type { GpuPool } from '../../gpu/kernel';
import { sharedBuffer } from '../../gpu/threeBridge';

/** Cells of the hash table of shaders/common.wgsl. */
export const PARTICLE_CELLS = 131072;
/** The count and up to 64 neighbours. */
const NEIGHBOUR_ROWS = 65;
const SPRINGS_PER_PARTICLE = 8;
/** Strings are thin places only, far fewer than the particles. */
const STRINGS_PER_PARTICLE = 0.25;
/** Bytes of the `Tether` struct of shaders/threads.wgsl. */
export const TETHER_BYTES = 32;
/** Six indices of a quad, and the instance count that the GPU fills in. */
const DRAW_ARGS = [6, 0, 0, 0, 0];

export interface FluidResources {
  readonly capacity: number;
  readonly maxStrings: number;
  readonly buffers: {
    // By slot. position: xyz and mass share, 0 is dead. velocity: xyz and density over rest density.
    readonly position: GPUBuffer; readonly velocity: GPUBuffer; readonly flags: GPUBuffer; readonly springs: GPUBuffer;
    readonly slotSorted: GPUBuffer;
    /** The follower of each particle that shows the wobble of a firm fluid (shaders/jiggle.wgsl). */
    readonly follower: GPUBuffer;
    /** The thread of each particle, and the same in cell order while the substep finds them. */
    readonly tether: GPUBuffer; readonly nextTether: GPUBuffer;
    // In cell order, of the last substep.
    readonly sortedPosition: GPUBuffer; readonly predicted: GPUBuffer; readonly sortedVelocity: GPUBuffer;
    readonly sortedSlot: GPUBuffer; readonly neighbours: GPUBuffer; readonly lambda: GPUBuffer; readonly delta: GPUBuffer;
    /** The end of each cell; the last entry is the number of live particles. */
    readonly cells: GPUBuffer; readonly sums: GPUBuffer;
    /** Four counters: bad numbers removed so far, live particles, strings tried, strings written. */
    readonly counts: GPUBuffer;
    readonly outPosition: GPUBuffer; readonly outAxis: GPUBuffer; readonly outVelocity: GPUBuffer;
    readonly particleArgs: GPUBuffer;
    readonly stringA: GPUBuffer; readonly stringB: GPUBuffer; readonly stringArgs: GPUBuffer;
  };
  readonly outputs: {
    readonly fluid: ParticleOutputs & { count: number };
    readonly strings: SegmentOutputs & { count: number };
  };
}

export function createFluidResources(renderer: WebGPURenderer, pool: GpuPool, tier: TierSpec): FluidResources {
  const capacity = tier.maxParticles;
  const maxStrings = capacity * STRINGS_PER_PARTICLE;

  const shared = (count: number) => {
    const attribute = new StorageInstancedBufferAttribute(count, 4);
    return { attribute, buffer: sharedBuffer(renderer, pool, attribute) };
  };
  const drawArgs = () => {
    const attribute = new IndirectStorageBufferAttribute(new Uint32Array(DRAW_ARGS), 5);
    return { attribute, buffer: sharedBuffer(renderer, pool, attribute, 'indirect') };
  };
  const position = shared(capacity);
  const axis = shared(capacity);
  const velocity = shared(capacity);
  const a = shared(maxStrings);
  const b = shared(maxStrings);
  const particleArgs = drawArgs();
  const stringArgs = drawArgs();
  const buffer = (name: string, floatsPerParticle: number) => pool.buffer(`fluid.${name}`, capacity * floatsPerParticle * 4);

  return {
    capacity,
    maxStrings,
    buffers: {
      position: buffer('position', 4),
      velocity: buffer('velocity', 4),
      flags: buffer('flags', 1),
      springs: buffer('springs', SPRINGS_PER_PARTICLE * 2),
      slotSorted: buffer('slotSorted', 1),
      follower: buffer('follower', 8),
      tether: buffer('tether', TETHER_BYTES / 4),
      nextTether: buffer('nextTether', TETHER_BYTES / 4),
      sortedPosition: buffer('sortedPosition', 4),
      predicted: buffer('predicted', 4),
      sortedVelocity: buffer('sortedVelocity', 4),
      sortedSlot: buffer('sortedSlot', 1),
      neighbours: buffer('neighbours', NEIGHBOUR_ROWS),
      lambda: buffer('lambda', 1),
      delta: buffer('delta', 4),
      cells: pool.buffer('fluid.cells', PARTICLE_CELLS * 4),
      // The sums of 512 blocks and of 2 super blocks.
      sums: pool.buffer('fluid.sums', (512 + 2) * 4),
      counts: pool.buffer('fluid.counts', 16),
      outPosition: position.buffer,
      outAxis: axis.buffer,
      outVelocity: velocity.buffer,
      particleArgs: particleArgs.buffer,
      stringA: a.buffer,
      stringB: b.buffer,
      stringArgs: stringArgs.buffer,
    },
    outputs: {
      fluid: {
        maxCount: capacity, count: 0, drawArgs: particleArgs.attribute,
        position: position.attribute, axis: axis.attribute, velocity: velocity.attribute,
      },
      strings: { maxCount: maxStrings, count: 0, drawArgs: stringArgs.attribute, a: a.attribute, b: b.attribute },
    },
  };
}
