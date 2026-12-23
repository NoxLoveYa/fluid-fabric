// Part S7a: the main thread side of the CPU simulation, with the worker's handler behind a stand-in for the worker.

import { describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../../../src/contracts/settings';
import type { FrameInput, GpuContext, SimOutputs } from '../../../src/contracts/simulation';
import { createHost } from '../../../src/simCpu/host';
import { createWithHost, type Host } from '../../../src/simCpu';
import type { FromWorker, ToWorker } from '../../../src/simCpu/protocol';
import { meshOf } from '../s1/meshes';
import { Scene, restStateOf } from './scene';

const FRAME: FrameInput = {
  deltaSeconds: 1 / 60, timeScale: 1, gravity: [0, -9.8, 0], cameraForward: [0, 0, -1], pointers: [],
};

/** Delivers as a worker does: later, with the transferred buffers moved. While `hold` is set, nothing is handled. */
function standIn() {
  const sent: ToWorker['type'][] = [];
  const waiting: ToWorker[] = [];
  const terminate = vi.fn();
  const worker: ReturnType<Host['spawn']> = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(message: ToWorker, options?: Transferable[] | StructuredSerializeOptions) {
      sent.push(message.type);
      const data = structuredClone(message, { transfer: options as ArrayBuffer[] });
      if (port.hold) waiting.push(data);
      else setTimeout(() => handle(data));
    },
    terminate,
  };
  const deliver = (data: FromWorker) => worker.onmessage?.call(worker as Worker, { data } as MessageEvent<FromWorker>);
  const handle = createHost((message, transfer) => {
    const data = structuredClone(message, { transfer });
    setTimeout(() => deliver(data));
  });
  const port = {
    hold: false,
    deliver,
    fail: (message: string) => worker.onerror?.call(worker as Worker, { message } as ErrorEvent),
    release() {
      port.hold = false;
      for (const data of waiting.splice(0)) setTimeout(() => handle(data));
    },
  };
  const host: Host = {
    spawn: () => worker,
    // A copy, as the geometry worker would hand over: the worker side keeps what it gets.
    build: async () => structuredClone(await restStateOf('sphere')),
  };
  return { host, sent, terminate, port };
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

  it('takes a new object in the middle of a rip, and then rips that one', async () => {
    const { host } = standIn();
    const simulation = await create(host);
    const depths: number[] = [];
    simulation.on('undoDepth', (depth) => depths.push(depth));
    const scene = await Scene.of('sphere');
    const { vertex, normal, side } = scene.openVertex();
    const at = scene.vertex(vertex);
    const inward = [-normal[0], -normal[1], -normal[2]] as const;
    // Out at 45 degrees to the normal, seen from 45 degrees: a rip only starts where the cloth faces the camera.
    const way = (i: 0 | 1 | 2, sign: number) => (side[i] + sign * normal[i]) * Math.SQRT1_2;
    const forward = [way(0, -1), way(1, -1), way(2, -1)] as const;
    const move = scene.sample('grab', 'move', [at[0] + way(0, 1), at[1] + way(1, 1), at[2] + way(2, 1)], forward);
    async function frames(count: number, pointers: FrameInput['pointers']) {
      for (let i = 0; i < count; i++) {
        simulation.step({ ...FRAME, cameraForward: forward, pointers: i === 0 || pointers[0]?.phase === 'move' ? pointers : [] });
        await simulation.idle();
      }
    }
    await frames(1, [scene.sample('grab', 'down', at, inward)]);
    await frames(60, [move]);
    expect(simulation.stats.tornCells).toBeGreaterThan(0);
    // A frame is on its way when the object changes.
    simulation.step({ ...FRAME, pointers: [move] });
    await simulation.loadObject(await meshOf('sphere'));
    expect([simulation.stats.tornCells, depths.at(-1)]).toEqual([0, 0]);
    // The pointer is still down, but the new fabric is not held by it.
    await frames(20, [move]);
    expect(simulation.stats.tornCells).toBe(0);
    // The outputs repeat the first column of vertices at the seam.
    const { columns } = scene.world.fabric;
    const o = (vertex + Math.floor(vertex / columns)) * 4;
    const resting = await simulation.readback('fabric.position');
    expect(Math.hypot(resting[o]! - at[0], resting[o + 1]! - at[1], resting[o + 2]! - at[2])).toBeLessThan(0.02);
    await frames(1, [scene.sample('grab', 'down', at, inward)]);
    await frames(60, [move]);
    expect(simulation.stats.tornCells).toBeGreaterThan(0);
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

  it('does not open, and does not wait, when the worker cannot start', async () => {
    const { host, port } = standIn();
    const build: Host['build'] = (request) => {
      port.fail('the script was blocked');
      return host.build(request);
    };
    await expect(create({ ...host, build })).rejects.toThrow('the script was blocked');
  }, 120_000);

  it('keeps a load that waits when a frame fails', async () => {
    const { host, sent, port } = standIn();
    const simulation = await create(host);
    const errors: unknown[] = [];
    simulation.on('error', (error) => errors.push(error));
    port.hold = true;
    sent.length = 0;
    const load = simulation.loadObject(await meshOf('sphere'));
    await vi.waitFor(() => expect(sent).toEqual(['load']));
    port.deliver({ type: 'failed', message: 'a bad frame', during: 'frame' });
    port.release();
    await load;
    expect(errors).toEqual([{ code: 'unstable', message: 'a bad frame', fatal: true }]);
    simulation.dispose();
  }, 120_000);

  it('does not let a command overtake the pointer input before it', async () => {
    const { host, sent } = standIn();
    const simulation = await create(host);
    sent.length = 0;
    simulation.step(FRAME);
    simulation.step({ ...FRAME, pointers: [{
      pointerId: 1, tool: 'cut', phase: 'down', pressure: 1, origin: [0, 0, 3], direction: [0, 0, -1],
    }] });
    simulation.dispatch({ type: 'undoTear' });
    await simulation.idle();
    simulation.step(FRAME);
    expect(sent).toEqual(['frame', 'frame', 'command']);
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
