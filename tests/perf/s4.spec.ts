// Part S4: what the contact of fluid and fabric costs on the GPU with every particle of the tier alive, pooled on a
// stretched span. It must be the only GPU work on the machine.

import { expect, test } from '@playwright/test';
import { TIER_SPECS } from '../../src/contracts/quality';
import { FRAME } from '../e2e/s4/objects';
import { startCouplingServer } from '../e2e/s4/server';
import type {} from '../e2e/s4/sim';
import { collectErrors } from '../helpers/errors';
import type { AppServer } from '../helpers/server';
import { gpuLoad } from './harness';

let server: AppServer;
test.beforeAll(async () => {
  server = await startCouplingServer();
});
test.afterAll(async () => {
  await server?.close();
});

for (const tier of ['high', 'medium'] as const) {
  for (const type of ['latex', 'fishnet'] as const) {
    test(`the coupling at ${tier}, ${type}`, async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(server.url);
      await page.waitForFunction(() => window.s4 !== undefined);
      const count = TIER_SPECS[tier].maxParticles;
      const load = gpuLoad();
      const measured = await page.evaluate(async ({ level, fabric, particles, object }) => {
        const s4 = window.s4!;
        await s4.load(object, level);
        s4.fabric(fabric);
        await s4.frames(120);
        const radius = Math.cbrt((3 * particles) / (4 * Math.PI)) * (level === 'high' ? 0.0125 : 0.0155) * 1.1;
        await s4.drop([0, 0.33 + radius, 0], particles);
        await s4.frames(45);
        const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
        const times = [];
        for (let frame = 0; frame < 90; frame++) {
          await s4.frames(1);
          const time = s4.stats().gpuMsPerTick;
          if (time) times.push(time);
        }
        const now = await s4.shares();
        const contact = await s4.contact();
        return {
          samples: times.length,
          total: median(times.map((t) => t.total)), coupling: median(times.map((t) => t.coupling)),
          fabric: median(times.map((t) => t.fabric)), fluid: median(times.map((t) => t.fluid)),
          live: now.live, pushedByFabric: contact.filter((value, i) => i % 4 === 1 && value === 1).length, errors: s4.errors,
        };
      }, { level: tier, fabric: type, particles: count, object: FRAME });
      console.log(`S4 perf ${tier} ${type}, GPU load before: ${load} %. ${JSON.stringify(measured)}`);

      expect([...errors, ...measured.errors]).toEqual([]);
      expect(measured.samples).toBeGreaterThan(60);
      expect(measured.live, 'live particles at the end').toBeGreaterThan(0.7 * count);
      if (tier === 'high') expect(measured.coupling, 'ms of coupling passes per tick').toBeLessThanOrEqual(0.3);
    });
  }
}
