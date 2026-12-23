// Part F10: strands of glue thin smoothly, a drawing holds still while the view turns, and the frame around the scene is for
// the keyboard only.

import { expect, test, type Page } from '@playwright/test';
import { startProductionServer, type AppServer } from '../helpers/server';
import { advance, look, open, patch, shoot, show, startServer, type Backend, type Place, type TestServer } from './f3/page';

let server: TestServer;
let app: AppServer;
test.beforeAll(async () => {
  [server, app] = await Promise.all([startServer(), startProductionServer()]);
});
test.afterAll(() => Promise.all([server?.close(), app?.close()]));
test.setTimeout(120_000);

declare global {
  interface Window {
    views?: Uint8ClampedArray[];
  }
}
/** Keeps the picture in the page, as the `at`th. */
const keep = (page: Page, at: number) => page.evaluate(async (k) => {
  (window.views ??= [])[k] = (await window.fluidChecks!.pixels()).data;
}, at);

const INK = 0;
const GLUE = 2;
for (const backend of ['webgpu', 'webgl2'] as const satisfies readonly Backend[]) {
  test.describe(backend, () => {
    for (const [name, fluid, color] of [['glue', GLUE, 'fluid.glue.color'], ['ink', INK, 'fluid.ink.color']] as const) {
      test(`a strand of ${name} thins without steps, in its own colour`, async ({ page }) => {
        const { noErrors } = await open(page, server, backend);
        // Another colour for every other fluid: a strand that takes the wrong one shows.
        await patch(page, { 'fluid.ink.color': '#20b040', 'fluid.water.color': '#20b040', 'fluid.glue.color': '#20b040', 'fluid.jelly.color': '#20b040', [color]: '#2a0a8c', 'post.grain': 0 });
        await look(page, [1.6, 0, 2.6], [1.6, 0, 1.2]);
        await show(page, 'none');
        await advance(page, 2);
        await keep(page, 0);
        await show(page, 'cone', fluid, backend === 'webgpu' ? 'high' : 'lite');
        await advance(page, 3);
        await keep(page, 1);
        await shoot(page, `cone-${name}-${backend}`);
        const { widths, green } = await page.evaluate(async () => {
          const { width, height } = await window.fluidChecks!.pixels();
          const [before, after] = [window.views![0]!, window.views![1]!];
          const widths: number[] = [];
          let green = 0;
          for (let y = 0; y < height; y++) {
            let count = 0;
            for (let i = y * width * 4; i < (y + 1) * width * 4; i += 4) {
              const by = Math.abs(after[i]! - before[i]!) + Math.abs(after[i + 1]! - before[i + 1]!) + Math.abs(after[i + 2]! - before[i + 2]!);
              if (by <= 60) continue;
              count++;
              if (after[i + 1]! > after[i + 2]! * 1.3 && after[i + 1]! > after[i]! * 1.3) green++;
            }
            widths.push(count);
          }
          return { widths, green };
        });
        const rows = widths.flatMap((count, y) => (count ? [y] : []));
        const [top, bottom] = [rows[0]!, rows.at(-1)!];
        // Clear of the drops at both ends.
        const strand = widths.slice(Math.round(top + (bottom - top) * 0.2), Math.round(top + (bottom - top) * 0.88));
        // A straight line through the widths: a step or a neck at a joint is far from it.
        const n = strand.length;
        const [mx, my] = [(n - 1) / 2, strand.reduce((a, b) => a + b, 0) / n];
        const slope = strand.reduce((sum, w, i) => sum + (i - mx) * (w - my), 0) / strand.reduce((sum, _, i) => sum + (i - mx) ** 2, 0);
        const off = Math.max(...strand.map((w, i) => Math.abs(w - my - slope * (i - mx))));
        console.log(`F10 ${backend} ${name}: ${n} rows, ${strand[0]} to ${strand.at(-1)} px wide, at most ${off.toFixed(1)} px off a cone, ${green} pixels in another colour`);
        expect(Math.min(...strand), 'no gap').toBeGreaterThan(1);
        expect(strand.at(-1)! / strand[0]!, 'it thins').toBeLessThan(0.6);
        expect(off, 'without steps').toBeLessThan(3);
        expect(green, 'in its own colour').toBeLessThan(10);
        await noErrors();
      });
    }

    test('the lines of a drawing glide when the view turns slowly', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await patch(page, { 'style.mode': 'toon', 'post.grain': 0, 'fabric.type': 'latex' });
      const [eye, at]: [Place, Place] = [[0.6, 1.3, 1.5], [0.3, 0.4, 0.2]];
      const VIEWS = 7;
      for (let k = 0; k < VIEWS; k++) {
        const [x, z, turn] = [eye[0] - at[0], eye[2] - at[2], k * 0.00025];
        await look(page, [at[0] + x * Math.cos(turn) - z * Math.sin(turn), eye[1], at[2] + x * Math.sin(turn) + z * Math.cos(turn)], at);
        await advance(page, 1);
        await keep(page, k);
      }
      // A line that moves evenly changes a pixel by nearly the same in each step. One that hops does not.
      const hops = await page.evaluate(() => {
        const light = window.views!.map((data) => Float32Array.from({ length: data.length / 4 }, (_, i) => 0.3 * data[i * 4]! + 0.59 * data[i * 4 + 1]! + 0.11 * data[i * 4 + 2]!));
        let count = 0;
        for (let i = 0; i < light[0]!.length; i++) {
          let sum = 0;
          for (let k = 1; k < light.length - 1; k++) sum += Math.abs(light[k - 1]![i]! - 2 * light[k]![i]! + light[k + 1]![i]!);
          if (sum / (light.length - 2) > 12) count++;
        }
        return count / light[0]!.length;
      });
      console.log(`F10 ${backend}: ${(hops * 100).toFixed(3)} % of the picture hops`);
      expect(hops).toBeLessThan(0.0025);
      await noErrors();
    });
  });
}

test('the frame around the scene shows for the keyboard only', async ({ page }) => {
  await page.goto(`${app.url}?tier=lite`);
  const scene = page.locator('#scene');
  await expect(scene.locator('canvas')).toBeVisible();
  const framed = () => scene.evaluate((element) => getComputedStyle(element, '::after').content !== 'none');

  // The loading screen lies over the scene at first.
  await expect(async () => {
    await page.mouse.click(640, 80);
    await expect(scene).toBeFocused({ timeout: 100 });
  }).toPass({ timeout: 30_000 });
  expect(await framed(), 'after a click').toBe(false);
  await page.keyboard.press('h');
  await page.keyboard.press('h');
  expect(await framed(), 'after a shortcut').toBe(false);
  await page.mouse.move(700, 100);
  expect(await framed(), 'while the mouse is used').toBe(false);

  await page.keyboard.press('Tab');
  await expect(scene).not.toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(scene).toBeFocused();
  expect(await framed(), 'reached with Tab').toBe(true);
  await page.keyboard.press('ArrowLeft');
  expect(await framed(), 'while the arrows turn the view').toBe(true);
  await page.mouse.click(640, 80);
  expect(await framed(), 'back to the mouse').toBe(false);
});