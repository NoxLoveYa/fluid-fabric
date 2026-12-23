// Part F8: what the drawn style costs on the GPU more than the realistic one, measured in turns on the same scene.
// It must be the only GPU work on the machine.

import { appendFile, mkdir } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { advance, open, patch, show, type TestServer } from '../e2e/f3/page';
import { startServer } from '../e2e/f4/page';
import { gpuLoad } from './harness';

let server: TestServer;
test.beforeAll(async () => {
  server = await startServer();
});
test.afterAll(() => server?.close());

const [WIDTH, HEIGHT] = [2560, 1440];
const TURNS = 4;
/** Milliseconds that the drawn style may take more. */
const LIMIT = 0.3;
const STYLES = ['realistic', 'toon'] as const;
const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

for (const [scene, fluid] of [['hero', 0], ['flood', 0], ['flood', 1]] as const) {
  test(`toon takes at most ${LIMIT} ms more than realistic, ${scene} of ${['ink', 'water'][fluid]}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: WIDTH, height: HEIGHT });
    const { adapter, noErrors } = await open(page, server, 'webgpu', 'high');
    await page.evaluate(([w, h]) => window.fluidChecks!.resolution(w!, h!, 1), [WIDTH, HEIGHT]);
    await show(page, scene, fluid, 'high');
    const load = gpuLoad();
    const frames: Record<string, number[]> = { realistic: [], toon: [] };
    const passes: Record<string, Record<string, number[]>> = { realistic: {}, toon: {} };
    const turns: string[] = [];
    for (let turn = 0; turn < TURNS; turn++) for (const style of STYLES) {
      await patch(page, { 'style.mode': style });
      await advance(page, 2);
      await page.evaluate(() => window.passTimes!(60));
      const found = await page.evaluate(() => window.passTimes!(150));
      frames[style]!.push(...found.frames);
      for (const [pass, values] of Object.entries(found.passes)) (passes[style]![pass] ??= []).push(...values);
      turns.push(`${style} ${median(found.frames).toFixed(3)}`);
    }
    const [plain, drawn] = STYLES.map((style) => median(frames[style]!)) as [number, number];
    const names = [...new Set(STYLES.flatMap((style) => Object.keys(passes[style]!)))];
    const report = `F8 ${scene}, fluid ${fluid}, high ${WIDTH}x${HEIGHT}, ${adapter.vendor} ${adapter.architecture}, GPU load before ${load} %: `
      + `realistic ${plain.toFixed(3)} ms, toon ${drawn.toFixed(3)} ms, ${(drawn - plain).toFixed(3)} ms more\n  turns: ${turns.join(', ')}\n`
      + names.map((name) => `  ${name.padEnd(18)} ${STYLES.map((style) => median(passes[style]![name] ?? [0]).toFixed(3)).join('  ')}`).join('\n');
    console.log(report);
    await mkdir('artifacts', { recursive: true });
    await appendFile('artifacts/f8-perf.log', `${new Date().toISOString()} ${report}\n`);
    await noErrors();
    expect(drawn - plain, 'ms more in toon').toBeLessThanOrEqual(LIMIT);
  });
}
