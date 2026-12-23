import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { SettingsPatch } from '../../src/contracts/settings';
import type { PointerHit } from '../../src/contracts/simulation';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { advance, look, open, patch, show, type Backend, type TestServer } from './f3/page';
import { startServer } from './f4/page';

let server: TestServer;
let app: AppServer;
test.beforeAll(async () => {
  [server, app] = await Promise.all([startServer(), startProductionServer()]);
});
test.afterAll(() => Promise.all([server?.close(), app?.close()]));

/** Edges of threads can differ in a few pixels between two pictures of the same. The ring has more than 250, and the weakest effect changes thousands. */
const FLICKER = 20;
const BACKENDS: readonly Backend[] = ['webgpu', 'webgl2'];
const tierOf = (backend: Backend) => (backend === 'webgpu' ? 'high' : 'lite');
const NOTHING = {
  'post.exposure': 0, 'post.toneMapping': 'none', 'post.bloom': 0, 'post.depthOfField': 0, 'post.grain': 0, 'post.vignette': 0,
} as const satisfies SettingsPatch;
const EFFECTS: Readonly<Record<string, SettingsPatch>> = {
  exposure: { 'post.exposure': 1 },
  neutral: { 'post.toneMapping': 'neutral' },
  agx: { 'post.toneMapping': 'agx' },
  aces: { 'post.toneMapping': 'aces' },
  bloom: { 'post.bloom': 1 },
  'depth of field': { 'post.depthOfField': 1 },
  vignette: { 'post.vignette': 1 },
  grain: { 'post.grain': 1 },
};

/** Keeps the picture under a name in the page. */
const keep = (page: Page, name: string) => page.evaluate(async (key) => {
  (window.kept ??= {})[key] = await window.fluidChecks!.pixels();
}, name);
/** How many pixels of two kept pictures differ, and by how much on average, in levels of 0 to 255. */
const compare = (page: Page, a: string, b: string) => page.evaluate(([one, two]) => {
  const [first, second] = [window.kept![one!]!, window.kept![two!]!];
  let [pixels, sum] = [0, 0];
  for (let i = 0; i < first.data.length; i += 4) {
    const by = Math.max(...[0, 1, 2].map((c) => Math.abs(first.data[i + c]! - second.data[i + c]!)));
    if (by) pixels++;
    sum += by;
  }
  return { pixels, mean: sum / (first.data.length / 4) };
}, [a, b]);
declare global {
  interface Window {
    kept?: Record<string, { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray }>;
  }
}
const passes = async (page: Page) => Object.keys((await page.evaluate(() => window.passTimes!(1))).passes);

for (const backend of BACKENDS) {
  test.describe(backend, () => {
    test('each effect changes the picture, and at zero it is as if it did not exist', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      // Nothing was drawn yet, so this pipeline has never had an effect.
      await patch(page, NOTHING);
      await show(page, 'hero', 0, tierOf(backend));
      await advance(page, 2);
      await keep(page, 'nothing');
      const bare = await passes(page);
      expect(bare.filter((name) => /bloom|focus|blur/.test(name))).toEqual([]);
      const seen: string[] = [];
      for (const [name, settings] of Object.entries(EFFECTS)) {
        await patch(page, settings);
        await keep(page, 'with');
        const during = await passes(page);
        await patch(page, NOTHING);
        await keep(page, 'after');
        const change = await compare(page, 'nothing', 'with');
        const left = await compare(page, 'nothing', 'after');
        seen.push(`${name} ${change.mean.toFixed(2)} (${during.length - bare.length} passes more)`);
        // Depth of field needs WebGPU.
        if (name === 'depth of field' && backend === 'webgl2') expect(change.pixels, name).toBeLessThanOrEqual(FLICKER);
        else expect(change.mean, name).toBeGreaterThan(0.2);
        // An effect that is still there changes most of the picture.
        expect(left.pixels, `${name} back at zero`).toBeLessThanOrEqual(FLICKER);
        expect(await passes(page), `${name} back at zero`).toEqual(bare);
      }
      console.log(`F4 ${backend} change in levels: ${seen.join(', ')}`);
      await noErrors();
    });

    test('switching effects 50 times makes nothing new', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await show(page, 'pour', 0, tierOf(backend));
      const steps = [NOTHING, ...Object.values(EFFECTS)];
      const counts = async (step: SettingsPatch) => {
        await patch(page, { ...NOTHING, ...step });
        await advance(page, 1);
        return page.evaluate(() => window.fluidChecks!.counts());
      };
      for (const step of steps) await counts(step);
      const before = await counts(NOTHING);
      for (let i = 0; i < 50; i++) await counts(steps[i % steps.length]!);
      const after = await counts(NOTHING);
      console.log(`F4 ${backend} after 50 switches: ${JSON.stringify(after)}, before ${JSON.stringify(before)}`);
      expect(after).toEqual(before);
      await noErrors();
    });

    test('the ring lies at the hit, and is gone without one', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await patch(page, { 'post.grain': 0 });
      await advance(page, 2);
      await keep(page, 'again');
      await keep(page, 'without');
      const [x, y] = [0.42, 0.42];
      const RADIUS = 0.08;
      const found = await page.evaluate(([x, y, radius]) => {
        const hit = window.fluidChecks!.pick(x!, y!);
        window.fluidChecks!.hit(hit, radius!);
        return hit !== null;
      }, [x, y, RADIUS]);
      expect(found, 'a hit on the object').toBe(true);
      await keep(page, 'ring');
      await page.evaluate(() => window.fluidChecks!.hit(null, 0.08));
      await keep(page, 'gone');
      const box = await page.evaluate(() => {
        const { without, ring } = window.kept!;
        const { width, height } = ring!;
        const [xs, ys]: [number[], number[]] = [[], []];
        for (let i = 0; i < ring!.data.length; i += 4) {
          if (Math.abs(ring!.data[i]! - without!.data[i]!) < 20) continue;
          xs.push((i / 4) % width);
          ys.push(Math.floor(i / 4 / width));
        }
        const span = (v: number[]) => v.reduce(([a, b], n) => [Math.min(a!, n), Math.max(b!, n)], [Infinity, -Infinity]) as [number, number];
        const [[left, right], [top, bottom]] = [span(xs), span(ys)];
        return { x: (left + right) / 2 / width, y: (top + bottom) / 2 / height, wide: (right - left) / height, tall: (bottom - top) / height, share: xs.length / width / height };
      });
      console.log(`F4 ${backend} ring at ${box.x.toFixed(3)}, ${box.y.toFixed(3)} for a hit at ${x}, ${y}; ${box.wide.toFixed(3)} x ${box.tall.toFixed(3)} of the height`);
      expect(Math.abs(box.x - x)).toBeLessThan(0.02);
      expect(Math.abs(box.y - y)).toBeLessThan(0.02);
      expect(box.tall).toBeLessThan(0.15);
      // A thin line and not a disc.
      expect(box.share).toBeGreaterThan(0.0003);
      expect(box.share).toBeLessThan(box.wide * box.tall * 0.5);
      const [noise, left] = [await compare(page, 'again', 'without'), await compare(page, 'without', 'gone')];
      console.log(`F4 ${backend} without a hit ${left.pixels} pixels differ, and ${noise.pixels} between two pictures of the same`);
      expect(left.pixels).toBeLessThanOrEqual(FLICKER);
      await noErrors();
    });

    test('a saved picture shows no ring', async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(`${app.url}?test=1&sim=stub${backend === 'webgl2' ? '&backend=webgl2' : ''}`);
      await page.waitForFunction(() => window.__fluidFabric !== undefined);
      expect(await page.evaluate(async () => (await window.__fluidFabric!.ready, window.__fluidFabric!.backend))).toBe(backend);
      // The grain moves on with every picture that is drawn.
      await page.evaluate(() => window.__fluidFabric!.patchSettings({ 'post.grain': 0 }));
      const canvas = (await page.locator('canvas').first().boundingBox())!;
      await page.mouse.move(canvas.x + canvas.width * 0.42, canvas.y + canvas.height * 0.42);
      await page.evaluate(() => window.__fluidFabric!.advance(3));
      const screen = await page.evaluate(() => window.__fluidFabric!.capture());
      const download = page.waitForEvent('download');
      await page.keyboard.press('p');
      const saved = `data:image/png;base64,${(await readFile(await (await download).path())).toString('base64')}`;
      const spots = await page.evaluate(async (pictures) => {
        const [a, b] = await Promise.all(pictures.map(async (url) => {
          const bitmap = await createImageBitmap(await (await fetch(url)).blob());
          const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
          pen.drawImage(bitmap, 0, 0);
          return pen.getImageData(0, 0, bitmap.width, bitmap.height);
        }));
        let [near, far] = [0, 0];
        for (let i = 0; i < a!.data.length; i += 4) {
          if (Math.abs(a!.data[i]! - b!.data[i]!) + Math.abs(a!.data[i + 1]! - b!.data[i + 1]!) === 0) continue;
          const [x, y] = [((i / 4) % a!.width) / a!.height, Math.floor(i / 4 / a!.width) / a!.height];
          if (Math.hypot(x - (0.42 * a!.width) / a!.height, y - 0.42) < 0.12) near++;
          else far++;
        }
        return { near, far };
      }, [screen, saved]);
      console.log(`F4 ${backend} screen against saved picture: ${spots.near} pixels differ at the pointer, ${spots.far} elsewhere`);
      expect(spots.near).toBeGreaterThan(100);
      expect(spots.far).toBeLessThanOrEqual(FLICKER);
      expect(errors).toEqual([]);
    });

    test('fluid seen from close by has no broken pixels', async ({ page }) => {
      const { noErrors } = await open(page, server, backend, backend === 'webgpu' ? 'high' : undefined);
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.evaluate(() => window.fluidChecks!.resolution(1920, 1080, 1));
      await patch(page, NOTHING);
      // Without the black net, nothing in the picture is black.
      await page.evaluate(() => window.fluidChecks!.drawFabric(false));
      await show(page, 'hero', 0, tierOf(backend));
      await look(page, [0.62, 1, 1.35], [0.2, 0.42, 0]);
      let black = 0;
      for (let frame = 0; frame < 5; frame++) {
        await advance(page, 2);
        black += await page.evaluate(async () => {
          const { data } = await window.fluidChecks!.pixels();
          let count = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! < 8) count++;
          return count;
        });
      }
      console.log(`F4 ${backend} black pixels in five pictures of fluid: ${black}`);
      expect(black).toBe(0);
      await noErrors();
    });

    test('the backdrop has no steps and no lines', async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      const { noErrors } = await open(page, server, backend);
      await patch(page, { 'post.grain': 0 });
      await advance(page, 2);
      const found = await page.evaluate(async () => {
        const { width, height, data } = await window.fluidChecks!.pixels();
        const at = (x: number, y: number) => data[(y * width + x) * 4 + 1]!;
        /** The wall left of the object. */
        const [x0, x1, y0, y1] = [0.02, 0.2, 0.05, 0.55].map((v, i) => Math.round(v * (i < 2 ? width : height))) as [number, number, number, number];
        let flat = 0;
        for (let y = y0; y < y1; y++) {
          let run = 1;
          for (let x = x0 + 1; x < x1; x++) flat = Math.max(flat, (run = at(x, y) === at(x - 1, y) ? run + 1 : 1));
        }
        /** Mean of every line of pixels in one direction, against the eight lines around it. */
        const lines = (length: number, count: number, value: (i: number, k: number) => number) => {
          const means = Array.from({ length }, (_, i) => Array.from({ length: count }, (_, k) => value(i, k)).reduce((a, b) => a + b) / count);
          return Math.max(...means.slice(4, -4).map((mean, i) =>
            Math.abs(mean - [0, 1, 2, 3, 5, 6, 7, 8].reduce((sum, k) => sum + means[i + k]!, 0) / 8)));
        };
        const [w, h] = [x1 - x0, y1 - y0];
        const straight = Math.max(
          lines(w, h, (i, k) => at(x0 + i, y0 + k)),
          lines(h, w, (i, k) => at(x0 + k, y0 + i)),
          // Both diagonals, inside a square.
          lines(w / 2, w / 2, (i, k) => at(x0 + i + k, y0 + k)),
          lines(w / 2, w / 2, (i, k) => at(x1 - 1 - i - k, y0 + k)),
        );
        /** How much single pixels differ from the four beside them. */
        const rough = (left: number, right: number, top: number, bottom: number) => {
          let [sum, count] = [0, 0];
          for (let y = Math.round(top * height); y < bottom * height; y++) for (let x = Math.round(left * width); x < right * width; x++) {
            sum += (at(x, y) - (at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1)) / 4) ** 2;
            count++;
          }
          return Math.sqrt(sum / count);
        };
        return { flat, straight, shadow: rough(0.67, 0.82, 0.76, 0.86), wall: rough(0.02, 0.2, 0.05, 0.55) };
      });
      console.log(`F4 ${backend} backdrop: longest run of one value ${found.flat} px, strongest line ${found.straight.toFixed(3)} levels, `
        + `roughness ${found.shadow.toFixed(2)} in the floor shadow and ${found.wall.toFixed(2)} on the wall`);
      expect(found.flat).toBeLessThanOrEqual(24);
      expect(found.straight).toBeLessThanOrEqual(0.35);
      // WebGL2 cannot read the map that makes the floor shadow smooth, and takes single samples instead.
      expect(found.shadow / found.wall).toBeLessThanOrEqual(backend === 'webgpu' ? 1.1 : 1.6);
      await noErrors();
    });
  });
}

test('depth of field is sharp at the pointer, and blurred nearer and farther', async ({ page }) => {
  const { noErrors } = await open(page, server, 'webgpu', 'high');
  await patch(page, NOTHING);
  await advance(page, 2);
  await keep(page, 'sharp');
  // Places that face the camera, sorted by distance.
  const places = await page.evaluate(() => {
    const found: { x: number; y: number; away: number; hit: PointerHit }[] = [];
    const stand = window.fluidChecks!.eye();
    for (let y = 0.1; y < 0.9; y += 0.02) for (let x = 0.25; x < 0.75; x += 0.0125) {
      const hit = window.fluidChecks!.pick(x, y);
      if (!hit) continue;
      const toEye = stand.map((v, i) => v - hit.position[i]!);
      const away = Math.hypot(...toEye);
      if (toEye.reduce((sum, v, i) => sum + v * hit.normal[i]!, 0) / away > 0.8) found.push({ x, y, away, hit });
    }
    found.sort((a, b) => a.away - b.away);
    return [found[0]!, found[found.length >> 1]!, found.at(-1)!];
  });
  /** Contrast between neighbours around a place, as a share of what it is without the effect. */
  const sharpness = (name: string) => page.evaluate(([key, at]) => at.map(({ x, y }) => {
    const [now, sharp] = [window.kept![key]!, window.kept!['sharp']!].map(({ width, height, data }) => {
      let sum = 0;
      const [cx, cy, reach] = [Math.round(x * width), Math.round(y * height), Math.round(height * 0.03)];
      for (let j = cy - reach; j < cy + reach; j++) for (let i = cx - reach; i < cx + reach; i++) {
        const k = (j * width + i) * 4;
        sum += Math.abs(data[k]! - data[k + 4]!) + Math.abs(data[k]! - data[k + width * 4]!);
      }
      return sum;
    }) as [number, number];
    return now / sharp;
  }), [name, places] as const);
  await patch(page, { 'post.depthOfField': 1 });
  for (const [chosen, name] of ['near', 'middle', 'far'].entries()) {
    await page.evaluate((hit) => window.fluidChecks!.hit(hit, 0), places[chosen]!.hit);
    // The focus needs a moment to get there.
    await advance(page, 200);
    await keep(page, name);
    const shares = await sharpness(name);
    console.log(`F4 focus on the ${name} place at ${places[chosen]!.away.toFixed(2)}: ${shares.map((v, i) => `${places[i]!.away.toFixed(2)} keeps ${(v * 100).toFixed(0)} %`).join(', ')}`);
    for (const [other, share] of shares.entries()) if (other !== chosen) expect(shares[chosen]!, `${name} against ${other}`).toBeGreaterThan(share * 1.2);
    // In front of the focus the blur is a layer of its own. Without it, 40 % and more was left.
    for (const share of shares.slice(0, chosen)) expect(share, `nearer than the ${name} place`).toBeLessThan(0.25);
  }
  await noErrors();
});
