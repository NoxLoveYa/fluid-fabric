// Part S8h: the parts of a simulation are built side by side, and the first one does not wait for its fabric to settle.
// Nothing of the scene may depend on which part was done first.

import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

interface Run {
  /** As first drawn, before any time has passed. */
  start: string;
  played: string;
  particles: number;
  depth: number[];
}

/** Opens the app, then cuts and pours at once. */
async function play(page: Page): Promise<Run> {
  await page.goto(`${server.url}?test=1&tier=high`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  return page.evaluate(async () => {
    const app = window.__fluidFabric!;
    await app.ready;
    const depth: number[] = [];
    app.simulation.on('undoDepth', (steps) => depth.push(steps));
    const start = await app.capture();
    app.setTool('cut');
    app.pointer({ phase: 'down', x: 0.4, y: 0.5 });
    for (let i = 1; i <= 20; i++) {
      app.pointer({ phase: 'move', x: 0.4 + 0.01 * i, y: 0.5 });
      await app.advance(1);
    }
    app.pointer({ phase: 'up', x: 0.6, y: 0.5 });
    app.setTool('pour');
    app.pointer({ phase: 'down', x: 0.5, y: 0.35 });
    await app.advance(90);
    app.pointer({ phase: 'up', x: 0.5, y: 0.35 });
    await app.advance(30);
    return { start, played: await app.capture(), particles: app.simulation.stats.liveParticles, depth };
  });
}

/** The mean and the largest difference of the pixels of two pictures, in levels of 255. */
function difference(page: Page, pictures: [string, string]): Promise<{ mean: number; max: number }> {
  return page.evaluate(async (urls) => {
    const [a, b] = await Promise.all(urls.map(async (url) => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      canvas.drawImage(bitmap, 0, 0);
      return canvas.getImageData(0, 0, bitmap.width, bitmap.height).data;
    }));
    let [sum, max] = [0, 0];
    for (let i = 0; i < a!.length; i += 4) {
      const step = Math.max(...[0, 1, 2].map((c) => Math.abs(a![i + c]! - b![i + c]!)));
      sum += step;
      max = Math.max(max, step);
    }
    return { mean: sum / (a!.length / 4), max };
  }, pictures);
}

// The GPU does not repeat a pour bit for bit (mean difference 1.7 also before S8h); the start repeats to one level.
test('two openings with one seed give the same picture, also after a cut and a pour at once', async ({ browser }) => {
  const results: Run[] = [];
  for (let i = 0; i < 2; i++) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = collectErrors(page);
    results.push(await play(page));
    expect(errors).toEqual([]);
    await context.close();
  }
  const [first, second] = results;
  expect(first!.particles, 'particles of the pour').toBeGreaterThan(500);
  expect(first!.depth, 'undo steps of the cut').toEqual([1]);
  expect(second!.depth).toEqual([1]);
  const page = await browser.newPage();
  expect((await difference(page, [first!.start, second!.start])).max, 'first pictures').toBeLessThanOrEqual(2);
  expect((await difference(page, [first!.played, second!.played])).mean, 'after the cut and the pour').toBeLessThan(4);
  await page.close();
  await test.info().attach('after the cut and the pour', {
    body: Buffer.from(first!.played.split(',')[1]!, 'base64'), contentType: 'image/png',
  });
});
