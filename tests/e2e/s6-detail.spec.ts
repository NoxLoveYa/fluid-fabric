// Part S6: loose threads, the ladder of a nylon rip and a cut that opens, through the real interface.

import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { AppServer } from '../helpers/server';
import { startTearingServer } from './s6/server';

const PULL = { direction: [1, 0.15, 0.6], ramp: 45, hold: 30 } as const;

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s6b/', import.meta.url));
/** A second copy of the pictures, when the caller names a folder. */
const COPIES = process.env.SHOTS_COPY;

async function shoot(name: string, url: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  const path = join(SHOTS, `${name}.png`);
  await writeFile(path, Buffer.from(url.split(',')[1]!, 'base64'));
  if (COPIES) {
    await mkdir(COPIES, { recursive: true });
    await copyFile(path, join(COPIES, `${name}.png`));
  }
}

test.describe('loose threads, ladder and cut', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startTearingServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });

  async function open(page: Page): Promise<() => Promise<void>> {
    const console: string[] = [];
    page.on('pageerror', (error) => console.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') console.push(message.text());
    });
    await page.goto(server.url);
    await page.waitForFunction(() => window.s6 !== undefined);
    await page.evaluate(async () => {
      await window.s6!.load('knot', 'high');
      await window.s6!.restart();
    });
    return async () => expect([...console, ...(await page.evaluate(() => window.s6!.errors))]).toEqual([]);
  }

  test('pictures of the threads, the ladder and a cut that opens', async ({ page }) => {
    test.setTimeout(600_000);
    const noErrors = await open(page);
    // The fabric, the name of its picture, and the camera: how far off the hole, and how much to the side.
    for (const [type, name, distance, turn] of [
      ['fishnet', 'threads-net', 0.6, 0.5], ['knit', 'threads-knit', 0.9, -0.35], ['lace', 'threads-lace', 0.55, 0],
      ['nylon', 'ladder-nylon', 0.55, 0], ['latex', 'rim-latex', 0.6, 0.5],
    ] as const) {
      const shots = await page.evaluate(async ({ type, pull, distance, turn }) => {
        const s = window.s6!;
        s.fabric(type);
        await s.restart();
        s.fabric(type);
        await s.pull({ ...pull, amount: 1.2 }, 120);
        const threads = (await s.threads()).length;
        return {
          wide: s.view(...(await s.aim(1.7, 0))),
          close: s.view(...(type === 'nylon' ? await s.aimAtRung(distance) : await s.aim(distance, turn))),
          damage: { ...(await s.damage()), dead: (await s.damage()).dead.length }, threads,
        };
      }, { type, pull: PULL, distance, turn });
      console.log(name, JSON.stringify({ damage: shots.damage, threads: shots.threads }));
      await shoot(name, shots.close);
      await shoot(`${name}-wide`, shots.wide);
    }

    const cuts = await page.evaluate(async () => {
      const s = window.s6!;
      s.fabric('latex');
      await s.restart();
      s.fabric('latex');
      await s.frames(30);
      const eye = [1.35, 0.1, 1.25] as const;
      const at = [0.82, -0.1, 0.2] as const;
      await s.cut([0.62, -0.14], [1.08, -0.06], 4);
      const first = s.view(eye, at);
      await s.frames(12);
      const second = s.view(eye, at);
      await s.frames(60);
      return [first, second, s.view(eye, at)];
    });
    for (const [index, url] of cuts.entries()) await shoot(`cut-${index + 1}`, url);
    await noErrors();
  });

  test('a cut is a slit at first, and gapes wider as the threads across it give way', async ({ page }) => {
    const noErrors = await open(page);
    const widths = await page.evaluate(async () => {
      const s = window.s6!;
      s.fabric('latex');
      await s.restart();
      s.fabric('latex');
      await s.frames(30);
      await s.cut([0.62, -0.14], [1.08, -0.06], 4);
      const found = [await s.opening()];
      for (let i = 0; i < 12; i++) {
        await s.frames(6);
        found.push(await s.opening());
      }
      return found;
    });
    console.log('opening', JSON.stringify(widths.map((w) => +(w * 1e4).toFixed(2))));
    const last = widths.at(-1)!;
    expect(last / widths[0]!, 'how much wider the hole ends than it began').toBeGreaterThan(1.8);
    // Not at once: a fifth of a second after the cut it is still on its way.
    expect(widths[2]!, 'area of a cell of the hole after 12 frames').toBeLessThan(0.8 * last);
    await noErrors();
  });

  test('the same drag rips about the same, however the frames fall', async ({ page }) => {
    const noErrors = await open(page);
    const found = await page.evaluate(async () => {
      const s = window.s6!;
      const rows: Record<string, number[]> = {};
      // A fast drag of a net, which the pinch follows at its top speed, and a long one of latex.
      for (const [type, amount, ramp] of [['fishnet', 1, 12], ['latex', 1.2, 45]] as const) {
        rows[type] = [];
        for (const frames of [[1 / 120], [1 / 60], [1 / 40], [1 / 40, 1 / 120, 1 / 60]]) {
          s.fabric(type);
          await s.restart();
          s.fabric(type);
          rows[type].push(await s.pullAt({ direction: [1, 0.15, 0.6], amount, ramp, hold: 30 }, frames));
        }
      }
      return rows;
    });
    console.log('frames', JSON.stringify(found));
    for (const [type, cells] of Object.entries(found)) {
      expect(Math.min(...cells), `torn cells of ${type}`).toBeGreaterThan(10);
      expect(Math.max(...cells) / Math.min(...cells), `largest over smallest rip of ${type}`).toBeLessThan(1.5);
    }
    await noErrors();
  });
});
