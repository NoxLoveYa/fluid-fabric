// What the fluid costs on the GPU. The limits hold only while nothing else uses it, so they are checked with
// GPU_TIMING=1, and any other run just prints what it measured.

import { expect, test } from '@playwright/test';
import type { TierId } from '../../../src/contracts/settings';
import { advance, open, shoot, show, startServer, type TestServer } from './page';

// Without this flag, the browser rounds the times to 0.1 ms.
test.use({ launchOptions: { args: ['--enable-unsafe-webgpu'] } });

let server: TestServer;
test.beforeAll(async () => {
  server = await startServer();
});
test.afterAll(() => server?.close());

const RUNS: readonly { readonly tier: TierId; readonly width: number; readonly height: number; readonly fluidScale: number; readonly limit?: number }[] = [
  { tier: 'high', width: 2560, height: 1440, fluidScale: 1, limit: 1.5 },
  { tier: 'medium', width: 1920, height: 1080, fluidScale: 0.75 },
];

for (const { tier, width, height, fluidScale, limit } of RUNS) {
  test(`GPU time at ${tier}, ${width}x${height}, fluidScale ${fluidScale}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    const { adapter, noErrors } = await open(page, server, 'webgpu', tier);
    await page.evaluate(([w, h, s]) => window.fluidChecks!.resolution(w!, h!, s!), [width, height, fluidScale]);
    // Taken in turns, so that other load on the GPU hits all three alike.
    const times = { bare: [] as number[], without: [] as number[], flooded: [] as number[] };
    for (let round = 0; round < 6; round++) {
      for (const name of ['bare', 'without', 'flooded'] as const) {
        await page.evaluate((shown) => window.fluidChecks!.drawFabric(shown), name !== 'bare');
        await show(page, name === 'flooded' ? 'flood' : 'none', 0, tier);
        await advance(page, 2);
        // The first round is the warm-up.
        const taken = await page.evaluate(async (warm) => {
          await window.fluidChecks!.frameTimes(warm);
          return window.fluidChecks!.frameTimes(60);
        }, round === 0 ? 60 : 20);
        if (round > 0) times[name].push(...taken);
      }
    }
    const summary = (values: number[]) => {
      values.sort((x, y) => x - y);
      return { median: values[Math.floor(values.length * 0.5)]!, p95: values[Math.floor(values.length * 0.95)]! };
    };
    const [bare, without, flooded] = [summary(times.bare), summary(times.without), summary(times.flooded)];
    const live = await page.evaluate(() => window.fluidChecks!.live());
    await shoot(page, `time-${tier}`);
    const fluid = flooded.median - without.median;
    const shown = (value: number) => value.toFixed(3);
    console.log(`TIME ${tier} ${width}x${height} scale ${fluidScale}, ${live} particles, ${adapter.vendor} ${adapter.architecture}: `
      + `fluid ${shown(fluid)} ms (p95 ${shown(flooded.p95 - without.median)}), whole frame ${shown(flooded.median)} ms (p95 ${shown(flooded.p95)}), `
      + `without fluid ${shown(without.median)} ms (p95 ${shown(without.p95)}), of which the real fabric ${shown(without.median - bare.median)} ms`);
    await noErrors();
    expect(live).toBeGreaterThan(tier === 'high' ? 60_000 : 30_000);
    if (limit !== undefined && process.env.GPU_TIMING) expect(fluid).toBeLessThanOrEqual(limit);
  });
}
