// Parts F7a and F7c: what a frame and each part of the object pass cost at Medium, by leaving it out in turns. It must be the only GPU work on the machine.

import { expect, test } from '@playwright/test';
import { advance, open, show, type TestServer } from '../e2e/f3/page';
import { startServer } from '../e2e/f4/page';
import { gpuLoad } from './harness';

let server: TestServer;
test.beforeAll(async () => {
  server = await startServer();
});
test.afterAll(() => server?.close());

const TURNS = 6;
const PARTS = ['nothing', 'object', 'backdrop', 'fabric-fishnet-contact'] as const;
const at = (values: readonly number[], share: number) => [...values].sort((a, b) => a - b)[Math.floor(values.length * share)] ?? 0;

test('at medium, 1920x1080, a frame takes at most 1.5 ms and the object pass 0.5', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const { adapter, noErrors } = await open(page, server, 'webgpu', 'medium');
  await page.evaluate(() => window.fluidChecks!.resolution(1920, 1080, 0.75));
  await show(page, 'flood', 0, 'medium');
  const load = gpuLoad();
  const times: Record<string, number[]> = {};
  const frames: number[] = [];
  for (let turn = 0; turn < TURNS; turn++) for (const part of PARTS) {
    await page.evaluate((name) => window.fluidChecks!.drawFabric(false, name), part);
    await advance(page, 1);
    await page.evaluate(() => window.passTimes!(20));
    const { passes, frames: whole } = await page.evaluate(() => window.passTimes!(80));
    if (part === 'nothing') frames.push(...whole);
    (times[part] ??= []).push(...passes.object!);
    await page.evaluate((name) => window.fluidChecks!.drawFabric(true, name), part);
    await advance(page, 1);
  }
  const whole = at(times.nothing!, 0.25);
  // The lower quarter: other programs can only make a pass longer.
  console.log(`F7a object pass, medium 1920x1080, ${adapter.vendor} ${adapter.architecture}, GPU load before ${load} %: ${whole.toFixed(3)} ms\n`
    + PARTS.slice(1).map((part) => `  without ${part.padEnd(24)} ${at(times[part]!, 0.25).toFixed(3)}`).join('\n')
    + `\n  everything drawn: ${at(frames, 0).toFixed(3)} at best, ${at(frames, 0.25).toFixed(3)} lower quarter, ${at(frames, 0.5).toFixed(3)} median`);
  await noErrors();
  expect(whole).toBeLessThanOrEqual(0.5);
  // A frame is one submit, so only other work on the GPU can stretch it.
  expect(at(frames, 0.25)).toBeLessThanOrEqual(1.5);
});
