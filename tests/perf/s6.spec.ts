// Part S6: what the fabric costs on the GPU with tearing, at rest and while a rip runs. It must be the only GPU work on
// the machine.

import { expect, test } from '@playwright/test';
import { startTearingServer } from '../e2e/s6/server';
import type {} from '../e2e/s6/sim';
import { collectErrors } from '../helpers/errors';
import type { AppServer } from '../helpers/server';
import { gpuLoad } from './harness';

let server: AppServer;
test.beforeAll(async () => {
  server = await startTearingServer();
});
test.afterAll(async () => {
  await server?.close();
});

for (const tier of ['high', 'medium'] as const) {
  for (const type of ['fishnet', 'latex'] as const) {
    test(`the fabric with tearing at ${tier}, ${type}`, async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(server.url);
      await page.waitForFunction(() => window.s6 !== undefined);
      const load = gpuLoad();
      const measured = await page.evaluate(async ({ level, fabric }) => {
        const s = window.s6!;
        await s.load('knot', level);
        s.fabric(fabric);
        await s.restart();
        s.fabric(fabric);
        const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
        const sample = async (frames: number, one: () => Promise<unknown>) => {
          const times: number[] = [];
          for (let i = 0; i < frames; i++) {
            await one();
            const time = s.stats().gpuMsPerTick;
            if (time) times.push(time.fabric);
          }
          return { samples: times.length, median: median(times), most: times.at(-1)! };
        };
        await s.frames(60);
        const rest = await sample(90, () => s.frames(1));
        await s.grab({ direction: [1, 0.15, 0.6], amount: 1.2, ramp: 45, hold: 90 });
        await s.pullFrames(35);
        const before = (await s.damage()).dead.length;
        const rip = await sample(100, () => s.pullFrames(1));
        const after = (await s.damage()).dead.length;
        await s.release(30);
        const torn = await sample(90, () => s.frames(1));
        return { rest, rip, torn, cells: [before, after], errors: s.errors };
      }, { level: tier, fabric: type });
      console.log(`S6 perf ${tier} ${type}, GPU load before: ${load} %. ${JSON.stringify(measured)}`);

      expect([...errors, ...measured.errors]).toEqual([]);
      for (const part of [measured.rest, measured.rip, measured.torn]) expect(part.samples).toBeGreaterThan(60);
      // Medium rips much less than High with the same pull.
      expect(measured.cells[1]! - measured.cells[0]!, 'cells that died while the rip was timed').toBeGreaterThan(5);
      if (tier === 'high') {
        for (const [name, part] of Object.entries({ rest: measured.rest, rip: measured.rip, torn: measured.torn })) {
          expect(part.median, `ms of fabric passes per tick, ${name}`).toBeLessThanOrEqual(0.45);
        }
      }
    });
  }
}
