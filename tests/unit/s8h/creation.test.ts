// The WebGPU simulation in src/sim/index.ts, run for real on a stand-in device: what is started together, what an
// out-of-memory scope holds, what is destroyed when a part fails or the simulation is disposed, and what an object change,
// an undo and a reset leave behind.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../../../src/contracts/settings';
import type { FrameInput, Simulation, SimulationOptions } from '../../../src/contracts/simulation';
import { createSimulation } from '../../../src/sim';
import { compile, type FakeGpu, fakeGpu, idle, stubGlobals } from './fakeGpu';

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

let fake: FakeGpu;

const object = { topology: { kind: 'tube' } } as SimulationOptions['object'];
const create = (): Promise<Simulation> => createSimulation({
  context: { backend: 'webgpu', device: fake.device, renderer: fake.renderer },
  object, settings: defaultSettings(), tier: 'low', seed: 1,
});

/** One entry point of each part that needs no other part's pipelines. */
const FIRST = [
  'fabricSolver/integrate', 'fabricSolver/solve', 'fabricSolver/restore', 'fabricOutput/renderVertices',
  'fabricPick/report', 'fluid.emit/emit', 'fluid.sort/scatter', 'fluid.threads/drawThreads',
];

beforeEach(() => {
  fake = fakeGpu();
  Object.assign(asked, { rest: 0, layers: 0 });
  stubGlobals();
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
    await compile(fake, made);
    (await made).dispose();
    expect(fake.alive()).toEqual([]);
  });

  it('makes the buffers and textures of every part in an out-of-memory scope', async () => {
    const made = create();
    await compile(fake, made);
    // The weave texture alone is made while the shaders compile; it is one of the smallest.
    const outside = fake.resources.filter((each) => each.scope !== 'out-of-memory').map((each) => each.label);
    expect(outside).toEqual(['coupling.tiles']);
    expect(fake.scopes).toEqual([]);
  });

  /** A buffer or texture of each part. */
  const PARTS = ['fabricPosition', 'fluid.springs', 'coupling.contact', 'maps.copy0', 'tearSnapshot'];
  const OUT_OF_MEMORY = { message: 'Out of graphics memory: full', code: 'out-of-memory' };

  it.each(PARTS)('reports running out of memory at %s and destroys all of it', async (label) => {
    fake.full = label;
    const made = create();
    await compile(fake, made);
    await expect(made).rejects.toMatchObject(OUT_OF_MEMORY);
    expect(fake.alive()).toEqual([]);
  });

  it.each(PARTS)('keeps the old object, and nothing of the next, when %s of the next runs out of memory', async (label) => {
    const made = create();
    await compile(fake, made);
    const simulation = await made;
    const before = fake.alive();
    fake.full = label;
    await expect(simulation.loadObject(object)).rejects.toMatchObject(OUT_OF_MEMORY);
    expect(fake.alive()).toEqual(before);
  });

  it.each(PARTS)('keeps the old object, and nothing of the next, when %s of the next cannot be made', async (label) => {
    const made = create();
    await compile(fake, made);
    const simulation = await made;
    const before = fake.alive();
    fake.broken = label;
    await expect(simulation.loadObject(object)).rejects.toThrow(`no ${label}`);
    expect(fake.alive()).toEqual(before);
  });

  // One of each part; maps also shows that a part which waits for another one is let go of.
  it.each([
    'fabricSolver/collide', 'fluid.springs/findStrings', 'coupling.contact/locate', 'maps.gather/gather', 'fabricTear/pace',
    'fabricThreads/hang',
  ])('destroys what every part has made when %s fails', async (broken) => {
    const made = create();
    await compile(fake, made, broken);
    await expect(made).rejects.toThrow(`no ${broken}`);
    expect(fake.alive()).toEqual([]);
  });

  it('does not wait for the first object to settle, and lets go of a next one when it is disposed meanwhile', async () => {
    fake.holdSettle = true;
    const made = create();
    await compile(fake, made);
    const simulation = await made;
    expect(fake.settling).toEqual([]);
    const next = simulation.loadObject(object);
    await compile(fake, Promise.race([next, vi.waitFor(() => expect(fake.settling).toHaveLength(1))]));
    simulation.dispose();
    fake.settling[0]!();
    await next;
    expect(fake.alive()).toEqual([]);
  });
});

describe('a running simulation', () => {
  const frame = (tool?: 'cut' | 'pour', timeScale = 1, phase: 'down' | 'up' = 'down'): FrameInput => ({
    deltaSeconds: 0.05, timeScale, gravity: [0, -5, 0], cameraForward: [0, 0, -1],
    pointers: tool ? [{ pointerId: 1, tool, phase, origin: [0, 0, 4], direction: [0, 0, -1], pressure: 1 }] : [],
  });
  const running = async (): Promise<Simulation> => {
    const made = create();
    await compile(fake, made);
    return made;
  };

  it('keeps the pace of the old fabric while the next object settles', async () => {
    const simulation = await running();
    simulation.step(frame(undefined, 0.25));
    fake.holdSettle = true;
    const next = simulation.loadObject(object);
    await compile(fake, vi.waitFor(() => expect(fake.settling).toHaveLength(1)));
    fake.passes.length = 0;
    for (let i = 0; i < 3; i++) simulation.step(frame(undefined, 0.25));
    expect(fake.passes).toContain('fabricSolver/solve');
    expect(fake.passes).not.toContain('fabricSolver/rescale');
    fake.settling[0]!();
    await next;
  });

  it.each(['fabricPosition', 'tearSnapshot'])('settles nothing when it is disposed as %s of the next object is made', async (label) => {
    const simulation = await running();
    fake.passes.length = 0;
    fake.made = (made) => {
      if (made === label) queueMicrotask(() => simulation.dispose());
    };
    await simulation.loadObject(object);
    expect(fake.passes).toEqual([]);
    expect(fake.alive()).toEqual([]);
  });

  it.each([
    ['nothing', null, true],
    ['a reset', { type: 'reset', scope: 'fabric' }, false],
  ] as const)('makes a cut that is answered after %s: %s', async (_, command, cuts) => {
    const simulation = await running();
    simulation.step(frame('cut'));
    if (command) simulation.dispatch(command);
    await idle();
    fake.passes.length = 0;
    simulation.step(frame());
    expect(fake.passes.includes('fabricEdit/cut')).toBe(cuts);
  });

  const fluidPasses = () => fake.passes.filter((label) => label?.startsWith('fluid.'));

  it('spends nothing on a fluid of which nothing is left', async () => {
    const simulation = await running();
    for (let i = 0; i < 3; i++) simulation.step(frame('pour'));
    simulation.step(frame('pour', 1, 'up'));
    // The counters say that no particle lives. A few frames, as not every one of them finds a buffer to read into.
    for (let i = 0; i < 3; i++) {
      await idle();
      simulation.step(frame());
    }
    fake.passes.length = 0;
    simulation.step(frame());
    expect(fluidPasses()).toEqual([]);
  });

  it('keeps what left the nozzle after the counters were read', async () => {
    const simulation = await running();
    fake.holdReads = 'fluid.readCounts';
    for (let i = 0; i < 2; i++) simulation.step(frame('pour'));
    simulation.step(frame('pour', 1, 'up'));
    // The read of the first frame: the second one has poured since.
    fake.reads[0]!();
    await idle();
    fake.passes.length = 0;
    simulation.step(frame());
    expect(fluidPasses()).not.toEqual([]);
  });
});
