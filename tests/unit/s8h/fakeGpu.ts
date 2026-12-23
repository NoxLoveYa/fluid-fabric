// A stand-in device that runs src/sim/index.ts for real: it records what is made and destroyed, holds back pipelines, and
// notes which passes are recorded.

import { vi } from 'vitest';
import type { SimulationOptions } from '../../../src/contracts/simulation';

interface Held {
  readonly label: string;
  resolve(): void;
  reject(error: Error): void;
}

interface ErrorScope {
  readonly filter: string;
  full: boolean;
}

interface Resource {
  readonly label: string;
  /** The filter of the error scope that was open when it was made. */
  readonly scope: string | null;
  destroyed: boolean;
  destroy(): void;
  createView(): object;
}

export function fakeGpu() {
  const resources: Resource[] = [];
  /** Compute pipelines that have been asked for and not yet made. */
  const pipelines: Held[] = [];
  const requested: string[] = [];
  const scopes: ErrorScope[] = [];
  const settling: (() => void)[] = [];
  const gpu = {
    resources, pipelines, requested, scopes, settling,
    /** The label of each pipeline that a pass was given. */
    passes: [] as string[],
    modules: 0,
    compiled: 0,
    /** A buffer or texture of this label runs out of memory. */
    full: null as string | null,
    /** Making a buffer or texture of this label throws. */
    broken: null as string | null,
    holdSettle: false,
    /** Reads of buffers whose label starts with this wait in `reads`. */
    holdReads: null as string | null,
    reads: [] as (() => void)[],
    /** Told each buffer and texture as it is made. */
    made: null as ((label: string) => void) | null,
    resource(label: string): Resource {
      if (label === gpu.broken) throw new Error(`no ${label}`);
      const scope = scopes.at(-1);
      if (scope && label === gpu.full) scope.full = true;
      const made: Resource = {
        label, scope: scope?.filter ?? null, destroyed: false,
        destroy: () => (made.destroyed = true),
        createView: () => ({}),
      };
      resources.push(made);
      gpu.made?.(label);
      return made;
    },
    alive: () => resources.filter((each) => !each.destroyed).map((each) => each.label),
    device: null as unknown as GPUDevice,
    renderer: null as unknown as SimulationOptions['context']['renderer'],
  };
  const pass = new Proxy({}, {
    get: (_, name) => name === 'setPipeline'
      ? (pipeline: { label: string }) => gpu.passes.push(pipeline.label)
      : () => {},
  });
  const encoder = {
    beginComputePass: () => pass, beginRenderPass: () => pass, finish: () => ({}),
    clearBuffer() {}, copyBufferToBuffer() {}, copyBufferToTexture() {}, copyTextureToBuffer() {}, copyTextureToTexture() {},
  };
  gpu.device = {
    features: new Set(),
    lost: new Promise(() => {}),
    queue: {
      writeBuffer() {}, writeTexture() {}, submit() {},
      onSubmittedWorkDone: () => new Promise<void>((resolve) => (gpu.holdSettle ? settling.push(resolve) : resolve())),
    },
    // What is read back is all zeros.
    createBuffer: ({ label, size }: { label?: string; size: number }) => Object.assign(gpu.resource(label ?? 'buffer'), {
      size,
      mapAsync: () => (gpu.holdReads && label?.startsWith(gpu.holdReads)
        ? new Promise<void>((resolve) => gpu.reads.push(resolve))
        : Promise.resolve()),
      getMappedRange: () => new ArrayBuffer(size),
      unmap() {},
    }),
    createTexture: ({ label }: { label?: string }) => gpu.resource(label ?? 'texture'),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => encoder,
    createShaderModule: ({ label }: { label: string }) => {
      gpu.modules++;
      return {
        label,
        getCompilationInfo: async () => {
          gpu.compiled++;
          return { messages: [] };
        },
      };
    },
    createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: ({ label }: { label: string }) => {
      requested.push(label);
      return new Promise((resolve, reject) =>
        pipelines.push({ label, resolve: () => resolve({ label, getBindGroupLayout: () => ({}) }), reject }));
    },
    pushErrorScope: (filter: string) => scopes.push({ filter, full: false }),
    popErrorScope: async () => {
      const scope = scopes.pop();
      return scope?.filter === 'out-of-memory' && scope.full ? { message: 'full' } : null;
    },
  } as unknown as GPUDevice;
  // What sharedBuffer asks of three.js: a buffer for each attribute, which the attribute destroys.
  const shared = new WeakMap<object, Resource>();
  gpu.renderer = {
    _attributes: {
      update(attribute: { addEventListener?: unknown; dispose?: () => void }) {
        const buffer = gpu.resource('shared');
        shared.set(attribute, buffer);
        attribute.dispose = () => buffer.destroy();
      },
    },
    backend: { get: (attribute: object) => ({ buffer: shared.get(attribute) }) },
  } as unknown as SimulationOptions['context']['renderer'];
  return gpu;
}

export type FakeGpu = ReturnType<typeof fakeGpu>;

/** The globals that the simulation reads and Node does not have. */
export function stubGlobals(): void {
  for (const name of ['GPUBufferUsage', 'GPUTextureUsage', 'GPUShaderStage', 'GPUMapMode']) {
    vi.stubGlobal(name, new Proxy({}, { get: () => 1 }));
  }
  // Node 22 has no Float16Array, which the distance field is written as.
  vi.stubGlobal('Float16Array', Uint16Array);
}

/** Makes every pipeline that is waited for, also those that are asked for in answer, until `done` has settled. */
export async function compile(fake: FakeGpu, done: Promise<unknown>, broken?: string): Promise<void> {
  let over = false;
  void done.finally(() => (over = true)).catch(() => {});
  while (!over) {
    for (const pipeline of fake.pipelines.splice(0)) {
      if (pipeline.label === broken) pipeline.reject(new Error(`no ${broken}`));
      else pipeline.resolve();
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Resolves once nothing more happens without an answer of the device. */
export const idle = () => new Promise((resolve) => setImmediate(resolve));
