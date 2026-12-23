// Part S3: what the fluid costs on the GPU with every particle of the tier alive. It must be the only GPU work on the
// machine. The fluid draws its outputs in the pass that the fabric shares, so its part is what that pass gains.

import { expect, test } from '@playwright/test';
import { FLUID_IDS } from '../../src/contracts/settings';
import { TIER_SPECS } from '../../src/contracts/quality';
import { startFluidServer } from '../e2e/s3/server';
import { TRAY } from '../e2e/s3/objects';
import type {} from '../e2e/s3/sim';
import { collectErrors } from '../helpers/errors';
import type { AppServer } from '../helpers/server';
import { gpuLoad } from './harness';

let server: AppServer;
test.beforeAll(async () => {
  server = await startFluidServer();
});
test.afterAll(async () => {
  await server?.close();
});

for (const tier of ['high', 'medium'] as const) {
  for (const fluid of FLUID_IDS) {
    test(`the fluid at ${tier}, ${fluid}`, async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(server.url);
      await page.waitForFunction(() => window.s3 !== undefined);
      const count = TIER_SPECS[tier].maxParticles;
      const load = gpuLoad();
      const measured = await page.evaluate(async ({ id, level, particles, tray }) => {
        const s3 = window.s3!;
        const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
        const sample = async (frames: number) => {
          const times: { fluid: number; output: number; total: number }[] = [];
          for (let frame = 0; frame < frames; frame++) {
            await s3.frames(1);
            const time = s3.stats().gpuMsPerTick;
            if (time) times.push(time);
          }
          return {
            samples: times.length, fluid: median(times.map((t) => t.fluid)), output: median(times.map((t) => t.output)),
            total: median(times.map((t) => t.total)),
          };
        };
        await s3.load(tray, level);
        s3.set({ 'pour.fluid': id });
        const empty = await sample(120);
        const top = s3.surface(0, 0, 1)!;
        // A ball of all the particles of the tier, dropped into a tray, where it slumps into a pool.
        const radius = Math.cbrt((3 * particles) / (4 * Math.PI)) * (level === 'high' ? 0.0125 : 0.0155);
        await s3.place([0, top + radius + 0.01, 0], () => true, particles);
        await s3.frames(20);
        const full = await sample(90);
        return { empty, full, live: s3.stats().liveParticles, errors: s3.errors };
      }, { id: fluid, level: tier, particles: count, tray: TRAY });
      const share = measured.full.fluid + measured.full.output - measured.empty.output;
      console.log(`S3 perf ${tier} ${fluid}, GPU load before: ${load} %, fluid share ${share.toFixed(3)} ms. ${JSON.stringify(measured)}`);

      expect([...errors, ...measured.errors]).toEqual([]);
      expect(measured.full.samples).toBeGreaterThan(60);
      expect(measured.live, 'live particles at the end').toBeGreaterThan(0.95 * count);
      if (tier === 'high') expect(share, 'ms of fluid passes per tick').toBeLessThanOrEqual(1.1);
    });
  }
}
