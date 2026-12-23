// Part S8e: a stain on the sphere has a ragged outline on both backends, also across the seam of the fabric grid.

import { expect, test, type Page } from '@playwright/test';
import { PRESETS } from '../../src/app/presets';
import { defaultSettings } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(() => server?.close());

/** Pours Inkblot from left to right over the top of the sphere and measures the two sides of the stain in its map. */
async function pourAndMeasure(page: Page) {
  const patch = { ...defaultSettings(), ...PRESETS.find((preset) => preset.id === 'inkblot')!.patch };
  return page.evaluate(async (patch) => {
    const app = window.__fluidFabric!;
    await app.ready;
    app.patchSettings(patch);
    await app.advance(2);
    app.simulation.dispatch({ type: 'reset', scope: 'all' });
    await app.advance(40);
    app.setTool('pour');
    const at = (share: number) => ({ x: 0.34 + 0.32 * share, y: 0.3 - 0.03 * share });
    app.pointer({ phase: 'down', ...at(0) });
    for (let i = 1; i <= 120; i++) {
      app.pointer({ phase: 'move', ...at(i / 120) });
      await app.advance(1);
    }
    app.pointer({ phase: 'up', ...at(1) });
    await app.advance(200);

    const map = await app.simulation.readback('fabric.stainMap');
    const [around, along] = app.simulation.outputs.fabric.cells;
    const texels = Math.round(Math.sqrt(map.length / 4 / around / along));
    const [width, height] = [around * texels, along * texels];
    // Specks do not count: the stain starts at a run of this many stained texels.
    const solid = Math.max(2, width / 128);
    const sides: [number[], number[]] = [[], []];
    let bothSides = 0;
    for (let y = 0; y < height; y++) {
      // Columns are counted from the far side of the sphere, so that the seam is in the middle.
      let first = -1, last = -1, run = 0;
      for (let x = 0; x < width; x++) {
        run = map[(y * width + ((x + width / 2) % width)) * 4 + 3]! > 0.1 ? run + 1 : 0;
        if (run < solid) continue;
        if (first < 0) first = x - solid + 1;
        last = x;
      }
      if (first < 0) continue;
      sides[0].push(first);
      sides[1].push(last);
      if (first < width / 2 && last > width / 2) bothSides++;
    }
    // The share of the middle rows whose edge is within 1/256 of the way around of one column: 1 for a straight cut.
    const straight = sides.map((edge) => {
      const middle = edge.slice(edge.length >> 2, (3 * edge.length) >> 2);
      const median = [...middle].sort((a, b) => a - b)[middle.length >> 1]!;
      return middle.filter((x) => Math.abs(x - median) <= width / 256).length / middle.length;
    });
    return { rows: sides[0].length / height, bothSides: bothSides / sides[0].length, left: straight[0]!, right: straight[1]! };
  }, patch);
}

for (const [name, query] of [['WebGPU', '?test=1&tier=high'], ['WebGL2', '?test=1&backend=webgl2']] as const) {
  test(`a stain has a ragged outline, also across the seam (${name})`, async ({ page }) => {
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    await page.goto(`${server.url}${query}`);
    await page.waitForFunction(() => window.__fluidFabric !== undefined);
    const result = await pourAndMeasure(page);
    console.log(`outline ${name} ${JSON.stringify(result)}`);
    expect(errors).toEqual([]);
    expect(result.rows, 'the stain runs down the sphere').toBeGreaterThan(0.4);
    expect(result.bothSides, 'it lies on both sides of the seam').toBeGreaterThan(0.5);
    expect((result.left + result.right) / 2, 'share of the sides that follows a grid line').toBeLessThan(0.6);
  });
}
