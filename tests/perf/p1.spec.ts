// The gates of phase P1, kept as a regression with the default ink. p2.spec.ts runs all seven gates.
// Numbers go to proto/results.json.

import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { countInside } from '../helpers/meshMeasures';
import { g1, g2, g3, g4, g7, knotTriangles } from './gates';
import { advance, fabric, open, particles, play, recorder, setup, useServer } from './harness';

const record = recorder(fileURLToPath(new URL('../../proto/results.json', import.meta.url)));
const SHOTS = fileURLToPath(new URL('../../artifacts/shots/p1/', import.meta.url));

useServer();
test('the prefix sum of both hash tables matches a sum on the CPU', async ({ page }) => {
  const { noErrors } = await open(page);
  const code = await readFile(new URL('../../proto/wgsl/scan.wgsl', import.meta.url), 'utf8');
  const wrong = await page.evaluate(async (source) => {
    const adapter = (await navigator.gpu.requestAdapter())!;
    const device = await adapter.requestDevice();
    const module = device.createShaderModule({ code: source });
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const results: number[] = [];
    // The sizes of the particle table and the fabric table.
    for (const cells of [131072, 65536]) {
      const input = new Uint32Array(cells).map((_, i) => (Math.imul(i, 2654435761) >>> 29));
      const data = device.createBuffer({ size: cells * 4, usage });
      const sums = device.createBuffer({ size: 514 * 4, usage });
      const staging = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(data, 0, input);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      for (const [entryPoint, groups] of [['scanBlocks', cells / 256], ['scanSums', Math.ceil(cells / 65536)], ['addSums', cells / 256]] as const) {
        const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          // scanSums reads only the block sums.
          entries: [data, sums].map((buffer, binding) => ({ binding, resource: { buffer } })).slice(entryPoint === 'scanSums' ? 1 : 0),
        }));
        pass.dispatchWorkgroups(groups);
      }
      pass.end();
      encoder.copyBufferToBuffer(data, 0, staging, 0, cells * 4);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const output = new Uint32Array(staging.getMappedRange());
      let sum = 0;
      let differences = 0;
      for (let i = 0; i < cells; i++) {
        if (output[i] !== sum) differences++;
        sum += input[i]!;
      }
      results.push(differences);
    }
    device.destroy();
    return results;
  }, code);
  await noErrors();
  expect(wrong).toEqual([0, 0]);
});

for (const tier of ['high', 'medium'] as const) {
  test(`G1 speed, ${tier}`, ({ page }) => g1(page, record, tier, 'ink'));
}
test('G2 no leaks through closed latex while dragged', ({ page }) => g2(page, record, 'ink'));
test('G3 net passes fluid, fine net holds it', ({ page }) => g3(page, record, 'ink'));
test('G4 ink moves a stretched span and lets it return', ({ page }) => g4(page, record, 'ink'));
for (const kind of ['fishnet', 'latex'] as const) {
  test(`G7 stable for 60 s, ${kind}`, ({ page }) => g7(page, record, kind, 'ink'));
}
test('screenshots', async ({ page }) => {
  const { noErrors } = await open(page);
  await mkdir(SHOTS, { recursive: true });
  const shots = [
    { name: 'pour-fishnet', fabric: 'fishnet', script: 'pour', frames: 240 },
    { name: 'pour-latex', fabric: 'latex', script: 'pour', frames: 240 },
    { name: 'drag-while-pouring', fabric: 'latex', script: 'drag', frames: 135 },
  ] as const;
  for (const shot of shots) {
    await setup(page, { tier: 'high', scene: 'knot', fabric: shot.fabric, netSize: 0.085 });
    await advance(page, 60);
    await play(page, shot.script);
    await advance(page, shot.frames);
    await page.evaluate(() => window.__proto!.capture());
    await page.screenshot({ path: `${SHOTS}${shot.name}.png` });
    if (shot.fabric === 'latex') {
      // A drag that lifts the cloth over the nozzle would pour into the tube and hide the fluid.
      const { alive } = await particles(page);
      expect(countInside(await fabric(page), knotTriangles(), alive), shot.name).toBeLessThanOrEqual(0.001 * alive.length / 4);
    }
  }
  await noErrors();
});
