// The creation of the WebGPU simulation in src/sim/index.ts, run for real on a stand-in device: what is started
// together, what an out-of-memory scope holds, and what is destroyed when a part fails or the simulation is disposed.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../../../src/contracts/settings';
import type { Simulation, SimulationOptions } from '../../../src/contracts/simulation';
import { createSimulation } from '../../../src/sim';

const asked = vi.hoisted(() => ({ rest: 0, layers: 0 }));

vi.mock('../../../src/geometry/restState', () => ({
  buildRestState: async () => {
    asked.rest++;
    const [around, along] = [8, 8];
    return {
      field: { resolution: 4, data: new Float32Array(4 ** 3 * 4) },
      grid: {
        cells: [around, along], rows: along, closedV: true, uvWorldSize: [1, 1],
        positions: new Float32Array(around * along * 3), rest: new Float32Array(around * along * 4),
      },
    };
  },
}));
vi.mock('../../../src/sim/coupling/openings', () => ({
  buildWeaveLayers: async () => {
    asked.layers++;
    return [];
  },
  createWeaveLayers: (pool: { own(destroy: () => void): void }) => {
    const texture = fake.resource('coupling.tiles');
    pool.own(() => texture.destroy());
    return texture;
  },
}));

interface Held {
  readonly label: string;
  resolve(): void;
  reject(error: Error): void;
}

interface Resource {
  readonly label: string;
  /** The error scope that was open when it was made. */
  readonly scope: string | null;
  destroyed: boolean;
  destroy(): void;
  createView(): object;
}

function fakeGpu() {
  const resources: Resource[] = [];
  /** Compute pipelines that have been asked for and not yet made. */
  const pipelines: Held[] = [];
  const requested: string[] = [];
  const scopes: string[] = [];
  const settling: (() => void)[] = [];
  const gpu = {
    resources, pipelines, requested, scopes, settling,
    modules: 0,
    compiled: 0,
    /** A buffer of this label runs out of memory. */
    full: null as string | null,
    holdSettle: false,
    resource(label: string): Resource {
      const made: Resource = {
        label, scope: scopes.at(-1) ?? null, destroyed: false,
        destroy: () => (made.destroyed = true),
        createView: () => ({}),
      };
      resources.push(made);
      return made;
    },
    alive: () => resources.filter((each) => !each.destroyed).map((each) => each.label),
    device: null as unknown as GPUDevice,
    renderer: null as unknown as SimulationOptions['context']['renderer'],
  };
  const pass = new Proxy({}, { get: () => () => {} });
  const encoder = {
    beginComputePass: () => pass, beginRenderPass: () => pass, finish: () => ({}),
    clearBuffer() {}, copyBufferToBuffer() {},
  };
  let ran: string | null = null;
  gpu.device = {
    features: new Set(),
    lost: new Promise(() => {}),
    queue: {
      writeBuffer() {}, writeTexture() {}, submit() {},
      onSubmittedWorkDone: () => new Promise<void>((resolve) => (gpu.holdSettle ? settling.push(resolve) : resolve())),
    },
    createBuffer: ({ label, size }: { label?: string; size: number }) => {
      if (label && label === gpu.full) ran = scopes.at(-1) ?? null;
      return Object.assign(gpu.resource(label ?? 'buffer'), { size });
    },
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
        pipelines.push({ label, resolve: () => resolve({ getBindGroupLayout: () => ({}) }), reject }));
    },
    pushErrorScope: (filter: string) => scopes.push(filter),
    popErrorScope: async () => {
      const scope = scopes.pop();
      return scope === 'out-of-memory' && ran === scope ? { message: 'full' } : null;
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

let fake: ReturnType<typeof fakeGpu>;

const object = { topology: { kind: 'tube' } } as SimulationOptions['object'];
const create = (): Promise<Simulation> => createSimulation({
  context: { backend: 'webgpu', device: fake.device, renderer: fake.renderer },
  object, settings: defaultSettings(), tier: 'low', seed: 1,
});

/** Makes every pipeline that is waited for, also those that are asked for in answer, until `done` has settled. */
async function compile(done: Promise<unknown>, broken?: string): Promise<void> {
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
const idle = () => new Promise((resolve) => setImmediate(resolve));

/** One entry point of each part that needs no other part's pipelines. */
const FIRST = [
  'fabricSolver/integrate', 'fabricSolver/solve', 'fabricSolver/restore', 'fabricOutput/renderVertices',
  'fabricPick/report', 'fluid.emit/emit', 'fluid.sort/scatter', 'fluid.threads/drawThreads',
];

beforeEach(() => {
  fake = fakeGpu();
  Object.assign(asked, { rest: 0, layers: 0 });
  for (const name of ['GPUBufferUsage', 'GPUTextureUsage', 'GPUShaderStage', 'GPUMapMode']) {
    vi.stubGlobal(name, new Proxy({}, { get: () => 1 }));
  }
  // Node 22 has no Float16Array, which the distance field is written as.
  vi.stubGlobal('Float16Array', Uint16Array);
});

describe('the creation of a simulation', () => {
  it('starts all modules and workers, then all pipelines that need no other part, before any is done', async () => {
    const made = create();
    // Nothing has been awaited yet: the workers run while the shaders compile.
    expect(asked).toEqual({ rest: 1, layers: 1 });
    expect(fake.modules).toBeGreaterThan(20);
    expect(fake.compiled).toBe(fake.modules);
    await idle();
    expect(fake.pipelines.map((each) => each.label)).toEqual(expect.arrayContaining(FIRST));
    expect(fake.requested.filter((label) => /^(coupling|maps|fabricTear)/.test(label))).toEqual([]);
    // The scope closes before the wait, so nothing that is made meanwhile can fall into it.
    expect(fake.scopes).toEqual([]);

    for (const pipeline of fake.pipelines.splice(0)) pipeline.resolve();
    await idle();
    expect(fake.pipelines.map((each) => each.label)).toEqual(expect.arrayContaining([
      'coupling.contact/applyContact', 'coupling.vertices/countVertices', 'fabricThreads/hang', 'fabricTear/derive',
      'fabricEdit/mend',
    ]));
    await compile(made);
    (await made).dispose();
    expect(fake.alive()).toEqual([]);
  });

  it('keeps the fabric and the fluid in the out-of-memory scope, and nothing else', async () => {
    const made = create();
    await compile(made);
    const inside = fake.resources.filter((each) => each.scope === 'out-of-memory').map((each) => each.label);
    expect(inside).toEqual(expect.arrayContaining(['objectSdf', 'fabricPosition', 'pickHits', 'fluid.cells', 'fluid.readCounts2']));
    expect(inside.filter((label) => /^(coupling|maps|tearRule|tearSnapshot|tearCuts|looseThread)/.test(label))).toEqual([]);
    const outside = fake.resources.filter((each) => each.scope === null).map((each) => each.label);
    expect(outside.filter((label) => /^(fabric|fluid|pick|batch)/.test(label))).toEqual([]);
  });

  it.each(['fabricPosition', 'fluid.springs'])('reports running out of memory at %s and destroys all of it', async (label) => {
    fake.full = label;
    const made = create();
    await compile(made);
    await expect(made).rejects.toThrow('Out of graphics memory: full');
    expect(fake.alive()).toEqual([]);
  });

  // One of each part; maps also shows that a part which waits for another one is let go of.
  it.each([
    'fabricSolver/collide', 'fluid.springs/findStrings', 'coupling.contact/locate', 'maps.gather/gather', 'fabricTear/pace',
    'fabricThreads/hang',
  ])('destroys what the other parts have made when %s fails', async (broken) => {
    const made = create();
    await compile(made, broken);
    await expect(made).rejects.toThrow(`no ${broken}`);
    // A part does not free what it made itself before its pipelines failed; every other part is gone.
    const own = /^fabricTear|^fabricThreads/.test(broken) ? /^(tear|looseThread|shared)/
      : broken.startsWith('fabric') ? /^(fabric|batch|pick|tearCounts|shared|cellMap|stainMap|filmMap|moistureMap)/
        : broken.startsWith('fluid') ? /^(fluid|shared)/
          : broken.startsWith('maps') ? /^(maps|objectFilm)/ : /^coupling\.(?!tiles)/;
    expect(fake.alive().filter((label) => !own.test(label))).toEqual([]);
  });

  it('does not wait for the first object to settle, and lets go of a next one when it is disposed meanwhile', async () => {
    fake.holdSettle = true;
    const made = create();
    await compile(made);
    const simulation = await made;
    expect(fake.settling).toEqual([]);
    const next = simulation.loadObject(object);
    await compile(Promise.race([next, vi.waitFor(() => expect(fake.settling).toHaveLength(1))]));
    simulation.dispose();
    fake.settling[0]!();
    await next;
    expect(fake.alive()).toEqual([]);
  });
});
