// Part S8d: the same pull leaves a hole of about the same world size on every quality tier, dry and inked.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { TIER_SPECS } from '../../src/contracts/quality';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s8d/', import.meta.url));
const TIERS = ['high', 'medium', 'low'] as const;

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

for (const inked of [false, true]) test(`a pull tears a hole of one size on every tier, ${inked ? 'inked' : 'dry'}`, async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectErrors(page);
  const holes: number[] = [];
  await mkdir(SHOTS, { recursive: true });
  for (const tier of TIERS) {
    await page.goto(`${server.url}?test=1&tier=${tier}`);
    await page.waitForFunction(() => window.__fluidFabric !== undefined);
    const result = await page.evaluate(async (inked) => {
      const app = window.__fluidFabric!;
      await app.ready;
      app.patchSettings({ 'post.grain': 0 });
      await app.advance(120);
      const at = async (phase: 'down' | 'move' | 'up', x: number, y: number, frames: number) => {
        app.pointer({ phase, x: x / 1280, y: y / 720 });
        await app.advance(frames);
      };
      if (inked) {
        app.setTool('pour');
        await at('down', 690, 215, 90);
        await at('up', 690, 215, 60);
      }
      app.setTool('grab');
      await at('down', 690, 265, 10);
      for (let i = 1; i <= 90; i++) await at('move', 690 + (530 * i) / 90, 265 - (225 * i) / 90, 1);
      await app.advance(45);
      await at('up', 1220, 40, 180);
      return { cells: app.simulation.stats.tornCells, png: await app.capture() };
    }, inked);
    await writeFile(`${SHOTS}rip-${tier}-${inked ? 'inked' : 'dry'}.png`, Buffer.from(result.png.split(',')[1]!, 'base64'));
    // Dead cells in units of High's, so that they measure the same area.
    const [around, along] = TIER_SPECS[tier].tubeGrid;
    const [most, longest] = TIER_SPECS.high.tubeGrid;
    holes.push(result.cells * (most / around) * (longest / along));
  }
  console.log(`S8d hole in High cells (${inked ? 'inked' : 'dry'}): ${TIERS.map((tier, i) => `${tier} ${holes[i]!.toFixed(0)}`).join(', ')}`);

  expect(errors).toEqual([]);
  expect(holes[0], 'the pull tears the net on High').toBeGreaterThan(15);
  for (const [i, tier] of TIERS.entries()) {
    expect(holes[i]! / holes[0]!, `hole on ${tier} against High`).toBeGreaterThan(0.6);
    expect(holes[i]! / holes[0]!, `hole on ${tier} against High`).toBeLessThan(1.7);
  }
});
