// Part S7a: the main thread side of the CPU simulation, with the worker's handler behind a stand-in for the worker.

import { describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../../../src/contracts/settings';
import type { FrameInput, GpuContext, SimOutputs } from '../../../src/contracts/simulation';
import { createHost } from '../../../src/simCpu/host';
import { createWithHost, type Host } from '../../../src/simCpu';
import type { FromWorker, ToWorker } from '../../../src/simCpu/protocol';
import { meshOf } from '../s1/meshes';
import { restStateOf } from './scene';

const FRAME: FrameInput = {
  deltaSeconds: 1 / 60, timeScale: 1, gravity: [0, -9.8, 0], cameraForward: [0, 0, -1], pointers: [],
};

/** Delivers as a worker does: later, with the transferred buffers moved. */
function standIn() {
  const sent: ToWorker['type'][] = [];
  const terminate = vi.fn();
  let onmessage: ((event: MessageEvent<FromWorker>) => void) | null = null;
  const handle = createHost((message, transfer) => {
    const data = structuredClone(message, { transfer });
    setTimeout(() => onmessage?.({ data } as MessageEvent<FromWorker>));
  });
  const host: Host = {
    spawn: () => ({
      set onmessage(listener: typeof onmessage) {
        onmessage = listener;
      },
      onerror: null,
      postMessage(message: ToWorker, options?: Transferable[] | StructuredSerializeOptions) {
        sent.push(message.type);
        const data = structuredClone(message, { transfer: options as ArrayBuffer[] });
        setTimeout(() => handle(data));
      },
      terminate,
    }),
    // A copy, as the geometry worker would hand over: the worker side keeps what it gets.
    build: async () => structuredClone(await restStateOf('sphere')),
  };
  return { host, sent, terminate };
}

async function create(host: Host) {
  return createWithHost({
    context: { backend: 'webgl2' } as GpuContext, object: await meshOf('sphere'), settings: defaultSettings(), tier: 'lite',
    seed: 1,
  }, host);
}

describe('CPU simulation', () => {
  it('fills the outputs of the contract and takes a new object', async () => {
    const { host } = standIn();
    const simulation = await create(host);
    const { fabric, generation, tier } = simulation.outputs;
    expect([simulation.kind, tier, generation]).toEqual(['cpu', 'lite', 1]);
    expect(fabric.position.array.length).toBe(fabric.vertexCount * 4);
    expect(fabric.position.array.some((x) => x !== 0)).toBe(true);
    expect([...simulation.capabilities.tools].sort()).toEqual(['blow', 'cut', 'grab', 'poke', 'pour', 'wipe']);
    const changed: SimOutputs[] = [];
    simulation.on('outputsChanged', (outputs) => changed.push(outputs));
    await simulation.loadObject(await meshOf('sphere'));
    expect(changed.map((outputs) => outputs.generation)).toEqual([2]);
    simulation.dispose();
  }, 120_000);

  it('pours: particles in the outputs, the readbacks, the stats and the nozzle', async () => {
    const { host } = standIn();
    const simulation = await create(host);
    const pointers = [{
      pointerId: 1, tool: 'pour' as const, phase: 'down' as const, pressure: 1,
      origin: [0, 0.3, 3] as const, direction: [0, 0, -1] as const,
    }];
    for (let i = 0; i < 20; i++) {
      simulation.step({ ...FRAME, pointers: i === 0 ? pointers : [] });
      await simulation.idle();
    }
    const { count, maxCount, position, velocity } = simulation.outputs.fluid;
    expect(count).toBeGreaterThan(0);
    expect(maxCount).toBe(4096);
    expect(simulation.stats.liveParticles).toBe(count);
    expect(simulation.nozzle?.fluid).toBe('ink');
    expect(position.array.slice(0, 4).some((x) => x !== 0)).toBe(true);
    // Ink is the first of FLUID_IDS.
    expect(velocity.array[3]).toBe(0);
    for (const source of ['fluid.position', 'fluid.axis', 'fluid.velocity', 'fluid.contact'] as const) {
      expect((await simulation.readback(source)).length).toBe(count * 4);
    }
    simulation.dispatch({ type: 'reset', scope: 'fluid' });
    simulation.step(FRAME);
    await simulation.idle();
    expect([simulation.outputs.fluid.count, simulation.nozzle]).toEqual([0, null]);
    simulation.dispose();
  }, 120_000);

  it('never queues more than one frame for the worker', async () => {
    const { host, sent } = standIn();
    const simulation = await create(host);
    sent.length = 0;
    for (let i = 0; i < 20; i++) simulation.step(FRAME);
    expect(sent).toEqual(['frame']);
    await simulation.idle();
    // What waited is capped to the ticks of one frame.
    simulation.step(FRAME);
    expect(simulation.stats.ticksLastFrame).toBe(3);
    await simulation.idle();
    simulation.dispose();
  }, 120_000);

  it('ends the worker on dispose, and lets no waiter hang', async () => {
    const { host, terminate } = standIn();
    const simulation = await create(host);
    simulation.step(FRAME);
    const waiting = simulation.idle();
    simulation.dispose();
    await waiting;
    expect(terminate).toHaveBeenCalledOnce();
  }, 120_000);
});
