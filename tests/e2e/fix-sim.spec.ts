// Faults of the simulation that only a GPU shows: loose cords after a change of fabric, the colour of the trace on the
// object, and a nylon ladder that repeats. And pictures of a pouring stream and of the loose cords.

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { Fabric } from '../../src/sim/fabric/fabric';
import type { Tearing } from '../../src/sim/fabric/tearing/tearing';
import type { AppServer } from '../helpers/server';
import { startTearingServer } from './s6/server';

const PULL = { direction: [1, 0.15, 0.6], amount: 1.2, ramp: 45, hold: 30 } as const;
const SHOTS = fileURLToPath(new URL('../../artifacts/shots/fix-sim/', import.meta.url));

async function shoot(name: string, url: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `${name}.png`), Buffer.from(url.split(',')[1]!, 'base64'));
}

test.describe('simulation fixes', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startTearingServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });

  async function open(page: Page, tier: 'low' | 'medium' | 'high' = 'high'): Promise<() => Promise<void>> {
    const console: string[] = [];
    page.on('pageerror', (error) => console.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') console.push(message.text());
    });
    await page.goto(server.url);
    await page.waitForFunction(() => window.s6 !== undefined);
    await page.evaluate(async (tier) => {
      await window.s6!.load('knot', tier);
      await window.s6!.restart();
    }, tier);
    return async () => expect([...console, ...(await page.evaluate(() => window.s6!.errors))]).toEqual([]);
  }

  test('the cords of a torn net are put away, as numbers, when the net becomes another fabric', async ({ page }) => {
    test.setTimeout(300_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async (pull) => {
      const s = window.s6!;
      s.fabric('fishnet');
      await s.pull(pull, 60);
      const { threadBuffers } = (s.inner() as unknown as { tearing: Tearing }).tearing;
      const read = async (buffer: GPUBuffer) => {
        const staging = s.device.createBuffer({ size: buffer.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const encoder = s.device.createCommandEncoder();
        encoder.copyBufferToBuffer(buffer, 0, staging, 0, buffer.size);
        s.device.queue.submit([encoder.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const values = new Float32Array(staging.getMappedRange().slice(0));
        staging.destroy();
        return values;
      };
      // The second word of the draw arguments is the number of pieces; the threads of the net are the first ones.
      const pieces = new Uint32Array((await read(threadBuffers.drawArgs)).buffer)[1]!;
      s.fabric('nylon');
      await s.frames(30);
      const [a, b] = [await read(threadBuffers.a), await read(threadBuffers.b)];
      const bad = [...a, ...b].filter((value) => !Number.isFinite(value)).length;
      let drawn = 0;
      for (let piece = 0; piece < pieces; piece++) if (a[4 * piece + 1]! > -100) drawn++;
      return { pieces, drawn, bad, picture: s.view(...(await s.aim(1.7, 0))) };
    }, PULL);
    await shoot('loose-cords', result.picture);
    expect(result.pieces, 'pieces of cord hung from the torn net').toBeGreaterThan(0);
    expect(result.bad, 'values of the thread buffers that are not finite').toBe(0);
    expect(result.drawn, 'pieces of cord still drawn on the other fabric').toBe(0);
    await noErrors();
  });

  test('a second fluid on a trace keeps one colour before and after it dries', async ({ page }) => {
    test.setTimeout(300_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async () => {
      const s = window.s6!;
      s.fabric('fishnet', {
        'fabric.netSize': 0.2, 'fluid.ink.color': '#ff0000', 'fluid.glue.color': '#0000ff',
        'fluid.ink.stainStrength': 0.5, 'fluid.glue.stainStrength': 1,
      });
      await s.frames(30);
      for (const fluid of ['ink', 'glue'] as const) {
        s.set({ 'pour.fluid': fluid });
        await s.pour(0.35, 1.2, 90);
        await s.frames(30);
      }
      // No particle is left to draw over the trace, so only the drying draws it again, slice by slice.
      s.reset('fluid');
      const before = await s.simulation().readback('objectFilm');
      await s.frames(40);
      const after = await s.simulation().readback('objectFilm');
      let traced = 0;
      let changed = 0;
      for (let at = 0; at < before.length; at += 4) {
        const [a, b] = [before[at + 3]!, after[at + 3]!];
        if (a < 0.1 || b < 0.1) continue;
        traced++;
        if (Math.abs(before[at]! / a - after[at]! / b) > 0.3 || Math.abs(before[at + 2]! / a - after[at + 2]! / b) > 0.3) changed++;
      }
      return { traced, changed };
    });
    console.log('trace', JSON.stringify(result));
    expect(result.traced).toBeGreaterThan(100);
    expect(result.changed, 'voxels whose colour the drying pass changed').toBe(0);
    await noErrors();
  });

  test('the pass that holds a ladder runs only while there is one, also after an undo', async ({ page }) => {
    test.setTimeout(300_000);
    const noErrors = await open(page);
    const sizes = await page.evaluate(async (pull) => {
      const s = window.s6!;
      s.fabric('nylon');
      const { tearCounts } = (s.inner() as unknown as { fabric: { state: { tearCounts: GPUBuffer } } }).fabric.state;
      /** Workgroups of the pass, as the GPU has them: the word at LADDER_ARGS_OFFSET. */
      const groups = async () => {
        const staging = s.device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const encoder = s.device.createCommandEncoder();
        encoder.copyBufferToBuffer(tearCounts, 64, staging, 0, 4);
        s.device.queue.submit([encoder.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const [value] = new Uint32Array(staging.getMappedRange().slice(0));
        staging.destroy();
        return value!;
      };
      const whole = await groups();
      await s.pull(pull, 60);
      const torn = await groups();
      // A second stroke, a cut across the other side; its undo goes back to the cloth with the ladder.
      await s.cut([-0.5, 0.45], [0.5, 0.45]);
      await s.settle();
      await s.undo();
      const undone = await groups();
      await s.undo();
      const mended = await groups();
      return { whole, torn, undone, mended };
    }, PULL);
    console.log('ladder pass', JSON.stringify(sizes));
    expect(sizes.whole).toBe(0);
    expect(sizes.torn).toBeGreaterThan(0);
    expect(sizes.undone).toBe(sizes.torn);
    expect(sizes.mended).toBe(0);
    await noErrors();
  });

  // The ladder alone: written into the fabric, then only substeps of the solver. A whole pull does not repeat bit for bit
  // for any fabric, which is the work of the tearing kernels.
  test('the same nylon ladder settles the same way every time', async ({ page }) => {
    test.setTimeout(300_000);
    const runs: number[] = [];
    for (let run = 0; run < 3; run++) {
      const noErrors = await open(page);
      runs.push(await page.evaluate(async () => {
        const s = window.s6!;
        s.fabric('nylon');
        await s.frames(4);
        const { fabric } = s.inner() as unknown as { fabric: Fabric };
        const around = fabric.grid.cells[0];
        // RUN and both threads broken, in two of every three rows of a strip three cells wide.
        const state = new Uint32Array(fabric.vertices);
        for (let row = 10; row < 110; row++) {
          if (row % 3) for (let column = 40; column < 43; column++) state[row * around + column] = 0x800003;
        }
        s.device.queue.writeBuffer(fabric.state.torn, 0, state);
        /** The solver's own positions; `fabric.position` has those of the render vertices, which a substep does not write. */
        const places = async () => {
          const { size } = fabric.state.position;
          const staging = s.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
          const encoder = s.device.createCommandEncoder();
          encoder.copyBufferToBuffer(fabric.state.position, 0, staging, 0, size);
          s.device.queue.submit([encoder.finish()]);
          await staging.mapAsync(GPUMapMode.READ);
          const values = new Float32Array(staging.getMappedRange().slice(0));
          staging.destroy();
          return values;
        };
        // The workgroups of the pass for ladders, at LADDER_ARGS_OFFSET, as the tearing writes them.
        const groups = new Uint32Array([Math.ceil(fabric.vertices / 64), 1, 1]);
        // Without that pass the counters end before this word.
        if (fabric.state.tearCounts.size > 64) s.device.queue.writeBuffer(fabric.state.tearCounts, 64, groups);
        for (let i = 0; i < 20; i++) {
          const encoder = s.device.createCommandEncoder();
          const pass = encoder.beginComputePass();
          fabric.substep(pass, 4);
          pass.end();
          s.device.queue.submit([encoder.finish()]);
        }
        let hash = 0x811c9dc5;
        const positions = await places();
        for (const word of new Uint32Array(positions.buffer)) hash = Math.imul(hash ^ word, 0x01000193) >>> 0;
        return hash;
      }));
      await noErrors();
    }
    expect(runs).toEqual([runs[0], runs[0], runs[0]]);
  });

  for (const tier of ['medium', 'low'] as const) {
    test(`pictures of a pouring stream on ${tier}`, async ({ page }) => {
      test.setTimeout(300_000);
      const noErrors = await open(page, tier);
      const picture = await page.evaluate(async () => {
        const s = window.s6!;
        const stroke = s.pourStroke(0.35, 1.2, 0, 1);
        const [origin, direction] = [stroke.origin(0), stroke.direction];
        for (let i = 0; i < 90; i++) {
          s.step([{ id: 1, tool: 'pour', phase: i === 0 ? 'down' : 'move', origin, direction }]);
          if (i % 4 === 3) await s.settle();
        }
        await s.settle();
        const [x, y, z] = s.nozzle()!.position;
        return s.view([x, y - 0.14, z + 0.6], [x, y - 0.14, z], 30);
      });
      await shoot(`stream-${tier}`, picture);
      await noErrors();
    });
  }
});
