// Part S7a: what the CPU fabric of the WebGL2 fallback costs. It must be the only heavy work on the machine.

import { expect, test } from '@playwright/test';
import type { FrameInput, PointerPhase } from '../../src/contracts/simulation';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

test('a tick takes at most 2.5 ms in the worker, and step at most 1.5 ms on the main thread', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&backend=webgl2`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);

  const measured = await page.evaluate(async () => {
    const simulation = window.__fluidFabric!.simulation as unknown as {
      step(input: FrameInput): void;
      idle(): Promise<void>;
      readonly stats: { tornCells: number };
    };
    /** A frame of two ticks, with the grab tool at `x` on the outer strand of the knot. */
    const frame = (phase: PointerPhase | null, x = 0.75): FrameInput => ({
      deltaSeconds: 1 / 60, timeScale: 1, gravity: [0, -9.8, 0], cameraForward: [0, 0, -1],
      pointers: phase === null ? []
        : [{ pointerId: 1, tool: 'grab', phase, pressure: 1, origin: [x, 0.1, 3], direction: [0, 0, -1] }],
    });
    const sample = async (input: (i: number) => FrameInput) => {
      const blocked: number[] = [];
      const answered: number[] = [];
      for (let i = 0; i < 300; i++) {
        const start = performance.now();
        simulation.step(input(i));
        blocked.push(performance.now() - start);
        await simulation.idle();
        answered.push((performance.now() - start) / 2);
      }
      const at = (values: number[], share: number) => values.sort((a, b) => a - b)[Math.floor(values.length * share)]!;
      return { tick: at(answered, 0.5), tickP95: at(answered, 0.95), step: at(blocked, 0.5), stepMax: at(blocked, 1 - 1 / 300) };
    };
    const rest = await sample(() => frame(null));
    const dragged = await sample((i) => frame(i === 0 ? 'down' : 'move', 0.95 + 0.15 * Math.sin(i / 20)));
    const torn = await sample((i) => frame('move', 0.95 + 0.75 * Math.min(1, i / 60)));
    return { rest, dragged, torn, tornCells: simulation.stats.tornCells, errors: window.__fluidFabric!.errors };
  });
  // The tick includes the messages and the writing of the outputs, so it is an upper bound.
  console.log(`S7 perf, ms: ${JSON.stringify(measured)}`);

  expect([...errors, ...measured.errors]).toEqual([]);
  expect(measured.tornCells, 'the long pull tears').toBeGreaterThan(0);
  for (const { tick, step } of [measured.rest, measured.dragged, measured.torn]) {
    expect(tick, 'ms of worker time per tick').toBeLessThanOrEqual(2.5);
    expect(step, 'ms that step blocks').toBeLessThanOrEqual(1.5);
  }
});
