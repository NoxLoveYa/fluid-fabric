// Part F9: what fluid leaves on fabric and object looks right. Real simulation, WebGPU. Every pair of pictures that is
// compared shows the same scene from the same place, without the fluid itself.

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { AppServer } from '../helpers/server';
import { startCouplingServer } from './s4/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/f9/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startCouplingServer(new URL('./f9/', import.meta.url));
});
test.afterAll(() => server?.close());
// Pouring and drying take a few thousand steps.
test.setTimeout(120_000);

type Place = 'water' | 'stain' | 'film';
/** Plays a scene and keeps its pictures in the page. */
async function play(page: Page, place: Place, ...args: string[]): Promise<void> {
  const seen: string[] = [];
  page.on('pageerror', (error) => seen.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') seen.push(message.text());
  });
  await page.goto(server.url);
  await page.waitForFunction(() => window.f9 !== undefined);
  const pictures = await page.evaluate(async ([name, rest]) => {
    const all = await (window.f9!.places[name] as (...of: string[]) => Promise<Record<string, string>>)(...rest);
    window.shown = {};
    for (const [key, url] of Object.entries(all)) window.shown[key] = await window.f9!.pixels(url);
    return all;
  }, [place, args] as const);
  await mkdir(SHOTS, { recursive: true });
  await Promise.all(Object.entries(pictures).map(([key, url]) =>
    writeFile(join(SHOTS, `${[place, ...args, key].join('-').replaceAll('#', '')}.png`), Buffer.from(url.split(',')[1]!, 'base64'))));
  expect([...seen, ...(await page.evaluate(() => window.f9!.errors))]).toEqual([]);
}
declare global {
  interface Window {
    shown?: Record<string, Uint8ClampedArray>;
  }
}

/** Where `changed` differs clearly from `from`: how many pixels, and the mean light and saturation of `of` there. */
const where = (page: Page, from: string, changed: string, of: string) => page.evaluate(([a, b, c]) => {
  const [before, after, seen] = [window.shown![a!]!, window.shown![b!]!, window.shown![c!]!];
  let [count, light, color] = [0, 0, 0];
  for (let i = 0; i < before.length; i += 4) {
    if (Math.max(...[0, 1, 2].map((k) => Math.abs(before[i + k]! - after[i + k]!))) < 24) continue;
    const [red, green, blue] = [seen[i]!, seen[i + 1]!, seen[i + 2]!];
    const most = Math.max(red, green, blue);
    count++;
    light += 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    color += most ? (most - Math.min(red, green, blue)) / most : 0;
  }
  return { count, light: light / count, color: color / count };
}, [from, changed, of]);

for (const color of ['#e8e2da', '#8a2f3a']) test(`water makes ${color} cloth deeper, until it dries`, async ({ page }) => {
  await play(page, 'water', 'knit', color);
  for (const style of ['', '-toon']) {
    const [dry, wet, dried] = [await where(page, `dry${style}`, `wet${style}`, `dry${style}`), await where(page, `dry${style}`, `wet${style}`, `wet${style}`), await where(page, `dry${style}`, `wet${style}`, `dried${style}`)];
    console.log(`F9 water ${color}${style}: ${JSON.stringify({ dry, wet, dried })}`);
    expect(wet.count, 'a place as large as the pour').toBeGreaterThan(20_000);
    expect(wet.light / dry.light, 'wet is darker').toBeLessThan(0.85);
    expect(wet.color, 'and its colour stronger').toBeGreaterThan(dry.color);
    expect(Math.abs(dried.light / dry.light - 1), 'dried is as before').toBeLessThan(0.05);
  }
});

test('dried ink is as strong on nylon as on knit, and has a dark rim', async ({ page }) => {
  for (const type of ['knit', 'nylon']) {
    await play(page, 'stain', type);
    const { ink, violet, dark } = await page.evaluate(() => {
      const data = window.shown!.dry!;
      const lights: number[] = [];
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [red, green, blue] = [data[i]!, data[i + 1]!, data[i + 2]!];
        // Violet: the backdrop is orange and the cloth nearly white.
        if (blue < red * 1.15 || blue < green * 1.15) continue;
        lights.push(red + green + blue);
        sum += (blue - green) / blue;
      }
      const middle = lights.toSorted((a, b) => a - b)[lights.length >> 1]!;
      return { ink: lights.length, violet: sum / lights.length, dark: lights.filter((light) => light < middle * 0.5).length / lights.length };
    });
    console.log(`F9 stain on ${type}: ${ink} pixels, ${violet.toFixed(2)} violet, ${(dark * 100).toFixed(1)} % in the rim`);
    expect(ink).toBeGreaterThan(20_000);
    expect(violet, `${type} is violet`).toBeGreaterThan(0.45);
    expect(dark, `the rim on ${type}`).toBeGreaterThan(0.04);
  }
});

test('ink leaves a clean film on the object, without a brown edge or holes', async ({ page }) => {
  await play(page, 'film', 'ink');
  const { film, brown } = await page.evaluate(() => {
    const [clean, near] = [window.shown!.clean!, window.shown!.near!];
    let [film, brown] = [0, 0];
    for (let i = 0; i < near.length; i += 4) {
      const [red, green, blue] = [near[i]!, near[i + 1]!, near[i + 2]!];
      const darker = clean[i]! + clean[i + 1]! + clean[i + 2]! - red - green - blue;
      if (darker < 60) continue;
      if (blue > green * 1.1) film++;
      else brown++;
    }
    return { film, brown };
  });
  console.log(`F9 film: ${film} pixels of ink, ${brown} brown ones`);
  expect(film).toBeGreaterThan(20_000);
  expect(brown / film).toBeLessThan(0.01);
});