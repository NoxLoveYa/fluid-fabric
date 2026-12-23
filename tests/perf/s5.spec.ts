// Part S5: what the maps cost on the GPU with every particle of the tier alive on a stretched span, soaking into it. It
// must be the only GPU work on the machine.

import { expect, test } from '@playwright/test';
import { TIER_SPECS } from '../../src/contracts/quality';
import { FRAME } from '../e2e/s4/objects';
import { startCouplingServer } from '../e2e/s4/server';
import type {} from '../e2e/s5/sim';
import { collectErrors } from '../helpers/errors';
import type { AppServer } from '../helpers/server';
import { gpuLoad } from './harness';

/** Budget of the maps passes per tick on the High tier, ms. */
const MAPS_BUDGET = 0.25;

let server: AppServer;
test.beforeAll(async () => {
  server = await startCouplingServer(new URL('../e2e/s5/', import.meta.url));
});
test.afterAll(async () => {
  await server?.close();
});

for (const tier of ['high', 'medium'] as const) {
  for (const type of ['nylon', 'knit', 'latex'] as const) {
    test(`the maps at ${tier}, ${type}`, async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(server.url);
      await page.waitForFunction(() => window.s5 !== undefined);
      const count = TIER_SPECS[tier].maxParticles;
      const load = gpuLoad();
      const measured = await page.evaluate(async ({ level, fabric, particles, object }) => {
        const s = window.s5!;
        await s.load(object, level);
        s.fabric(fabric);
        await s.frames(120);
        const radius = Math.cbrt((3 * particles) / (4 * Math.PI)) * (level === 'high' ? 0.0125 : 0.0155) * 1.1;
        await s.drop([0, 0.33 + radius, 0], particles);
        await s.frames(45);
        const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
        const times: NonNullable<ReturnType<typeof s.stats>['gpuMsPerTick']>[] = [];
        for (let frame = 0; frame < 120; frame++) {
          await s.frames(1);
          const time = s.stats().gpuMsPerTick;
          if (time) times.push(time);
        }
        const of = (part: 'total' | 'maps' | 'coupling' | 'fabric' | 'fluid') => +median(times.map((t) => t[part])).toFixed(3);
        return {
          samples: times.length,
          maps: of('maps'), coupling: of('coupling'), fabric: of('fabric'), fluid: of('fluid'), total: of('total'),
          live: (await s.living()).count, errors: s.errors,
        };
      }, { level: tier, fabric: type, particles: count, object: FRAME });
      console.log(`S5 perf ${tier} ${type}, GPU load before: ${load} %. ${JSON.stringify(measured)}`);

      expect([...errors, ...measured.errors]).toEqual([]);
      expect(measured.samples).toBeGreaterThan(80);
      expect(measured.maps, 'the maps are timed').toBeGreaterThan(0);
      if (tier === 'high') expect(measured.maps, 'ms of maps passes per tick').toBeLessThanOrEqual(MAPS_BUDGET);
    });
  }
}
