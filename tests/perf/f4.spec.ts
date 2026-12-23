// Part F4: what everything that is drawn costs on the GPU, with the real fabric under as much fluid as the tier holds.
// It must be the only GPU work on the machine.

import { appendFile, mkdir } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { SettingsPatch, TierId } from '../../src/contracts/settings';
import { advance, open, patch, show, type TestServer } from '../e2e/f3/page';
import { shoot, startServer } from '../e2e/f4/page';
import { gpuLoad } from './harness';

let server: TestServer;
test.beforeAll(async () => {
  server = await startServer();
});
test.afterAll(() => server?.close());

const TIERS: readonly { readonly tier: TierId; readonly width: number; readonly height: number; readonly fluidScale: number; readonly limit: number }[] = [
  { tier: 'high', width: 2560, height: 1440, fluidScale: 1, limit: 3.5 },
  { tier: 'medium', width: 1920, height: 1080, fluidScale: 0.75, limit: 1.5 },
];
const LOOKS: Readonly<Record<string, SettingsPatch>> = {
  default: {},
  'depth of field 0.5': { 'post.depthOfField': 0.5 },
};

const at = (values: readonly number[], share: number) => [...values].sort((a, b) => a - b)[Math.floor(values.length * share)] ?? 0;

for (const { tier, width, height, fluidScale, limit } of TIERS) {
  test(`everything drawn at ${tier}, ${width}x${height}, takes at most ${limit} ms`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { adapter, noErrors } = await open(page, server, 'webgpu', tier);
    await page.evaluate(([w, h, s]) => window.fluidChecks!.resolution(w!, h!, s!), [width, height, fluidScale]);
    await show(page, 'flood', 0, tier);
    const live = await page.evaluate(() => window.fluidChecks!.live());
    const medians: Record<string, number> = {};
    for (const [name, settings] of Object.entries(LOOKS)) {
      const load = gpuLoad();
      await patch(page, settings);
      await advance(page, 2);
      await page.evaluate(() => window.passTimes!(120));
      const { frames, passes } = await page.evaluate(() => window.passTimes!(300));
      medians[name] = at(frames, 0.5);
      const rows = Object.entries(passes).map(([pass, values]) => `  ${pass.padEnd(18)} ${at(values, 0.5).toFixed(3)}  (p95 ${at(values, 0.95).toFixed(3)})`);
      const report = `F4 ${tier} ${width}x${height} fluid scale ${fluidScale}, ${name}, ${live} particles, ${adapter.vendor} ${adapter.architecture}, GPU load before ${load} %\n`
        + `  total ${at(frames, 0.5).toFixed(3)} ms (p95 ${at(frames, 0.95).toFixed(3)}, min ${at(frames, 0).toFixed(3)})\n${rows.join('\n')}`;
      console.log(report);
      await mkdir('artifacts', { recursive: true });
      await appendFile('artifacts/f4-perf.log', `${new Date().toISOString()} ${report}\n`);
    }
    await shoot(page, `perf-${tier}`);
    await noErrors();
    expect(live).toBeGreaterThan(tier === 'high' ? 60_000 : 30_000);
    expect(medians.default, 'ms for the default look').toBeLessThanOrEqual(limit);
  });
}
