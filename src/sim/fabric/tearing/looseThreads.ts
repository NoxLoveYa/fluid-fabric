// The loose threads of a torn rim on the CPU side: their buffers, the kernel that moves them, and their part of an undo
// step. tear.wgsl hangs new ones, threads.wgsl moves them and writes what the renderer draws.

import { IndirectStorageBufferAttribute, StorageInstancedBufferAttribute, type WebGPURenderer } from 'three/webgpu';
import { LOOSE_THREAD_SEGMENTS } from '../../../contracts/quality';
import type { SegmentOutputs } from '../../../contracts/simulation';
import type { GpuPool, Kernel, KernelFactory } from '../../../gpu/kernel';
import { sharedBuffer } from '../../../gpu/threeBridge';
import { SNAPSHOT_SLOTS } from './history';

/** Eight points and the places they were at one tick before, as vec4. */
const THREAD_BYTES = 16 * 16;

export interface LooseThreadSystem {
  readonly outputs: SegmentOutputs & { count: number };
  /** The buffers behind `outputs`, which tests read back. */
  readonly drawn: { readonly a: GPUBuffer; readonly b: GPUBuffer; readonly drawArgs: GPUBuffer };
  /** What `derive` of tear.wgsl writes a new thread into. */
  readonly buffer: GPUBuffer;
  /** Written by `begin` of tear.wgsl: the draw arguments, and the workgroups of `move`. */
  readonly drawArgs: GPUBuffer;
  readonly workArgs: GPUBuffer;
  /** Resolves when `move` can be used. All else can be used at once. */
  readonly ready: Promise<unknown>;
  /** Moves the threads by one tick. */
  move(pass: GPUComputePassEncoder): void;
  /** The threads as they are, for the undo step of this slot. `count` is the place of their number. */
  keep(encoder: GPUCommandEncoder, slot: number, count: { buffer: GPUBuffer; offset: number }): void;
  restore(encoder: GPUCommandEncoder, slot: number, count: { buffer: GPUBuffer; offset: number }): void;
  /** Draws none, until `begin` has counted them again. */
  hide(encoder: GPUCommandEncoder): void;
}

export interface ThreadSources {
  readonly renderer: WebGPURenderer;
  readonly factory: KernelFactory;
  readonly pool: GpuPool;
  readonly module: GPUShaderModule;
  /** The bindings of the kernel that are not buffers of the threads. */
  readonly bindings: Record<number, GPUBindingResource>;
}

/** `max` threads at most: when all are in use, a new one takes the place of the oldest. */
export function createLooseThreads(
  { renderer, factory, pool, module, bindings }: ThreadSources, max: number,
): LooseThreadSystem {
  const slots = Math.max(1, max);
  const shared = () => {
    const attribute = new StorageInstancedBufferAttribute(slots * LOOSE_THREAD_SEGMENTS, 4);
    return { attribute, buffer: sharedBuffer(renderer, pool, attribute) };
  };
  const [a, b] = [shared(), shared()];
  const args = new IndirectStorageBufferAttribute(new Uint32Array([6, 0, 0, 0, 0]), 5);
  const drawArgs = sharedBuffer(renderer, pool, args, 'indirect');
  const bytes = slots * THREAD_BYTES;
  const buffer = pool.buffer('looseThreads', bytes);
  const kept = pool.buffer('looseThreadSnapshot', SNAPSHOT_SLOTS * bytes);
  const keptCount = pool.buffer('looseThreadCounts', SNAPSHOT_SLOTS * 4);
  const workArgs = pool.buffer(
    'looseThreadWork', new Uint32Array([0, 1, 1]),
    GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
  );
  let kernel: Kernel;
  const ready = factory.create(module, 'hang', {
    ...bindings, 7: { buffer }, 8: { buffer: a.buffer }, 9: { buffer: b.buffer },
  }).then((made) => (kernel = made));

  return {
    outputs: { maxCount: max * LOOSE_THREAD_SEGMENTS, count: 0, drawArgs: args, a: a.attribute, b: b.attribute },
    drawn: { a: a.buffer, b: b.buffer, drawArgs },
    buffer,
    drawArgs,
    workArgs,
    ready,
    move(pass) {
      if (max === 0) return;
      pass.setPipeline(kernel.pipeline);
      pass.setBindGroup(0, kernel.group);
      pass.dispatchWorkgroupsIndirect(workArgs, 0);
    },
    keep(encoder, slot, count) {
      encoder.copyBufferToBuffer(buffer, 0, kept, slot * bytes, bytes);
      encoder.copyBufferToBuffer(count.buffer, count.offset, keptCount, slot * 4, 4);
    },
    restore(encoder, slot, count) {
      encoder.copyBufferToBuffer(kept, slot * bytes, buffer, 0, bytes);
      encoder.copyBufferToBuffer(keptCount, slot * 4, count.buffer, count.offset, 4);
    },
    hide(encoder) {
      encoder.clearBuffer(drawArgs, 4, 4);
      encoder.clearBuffer(workArgs, 0, 4);
    },
  };
}
