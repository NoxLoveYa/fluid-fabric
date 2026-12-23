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
      // A fast drag of a net, which the pinch follows at its top speed, a slow one of it and a long one of latex.
      for (const [name, type, amount, ramp] of [
        ['fishnet', 'fishnet', 1, 12], ['slow fishnet', 'fishnet', 1, 90], ['latex', 'latex', 1.2, 45],
      ] as const) {
        rows[name] = [];
        for (const frames of [[1 / 120], [1 / 60], [1 / 40], [1 / 40, 1 / 120, 1 / 60]]) {
          s.fabric(type);
          await s.restart();
          s.fabric(type);
          rows[name]!.push(await s.pullAt({ direction: [1, 0.15, 0.6], amount, ramp, hold: 30 }, frames));
        }
      }
      return rows;
    });
    console.log('frames', JSON.stringify(found));
    for (const [type, cells] of Object.entries(found)) {
      expect(Math.min(...cells), `torn cells of ${type}`).toBeGreaterThan(10);
      expect(Math.max(...cells) / Math.min(...cells), `largest over smallest rip of ${type}`).toBeLessThan(type === 'slow fishnet' ? 1.3 : 1.5);
    }
    await noErrors();
  });

  test('threads hang from torn rims, keep their length, stay outside the object, and undo takes them', async ({ page }) => {
    test.setTimeout(300_000);
    const noErrors = await open(page);
    for (const type of ['fishnet', 'knit'] as const) {
      const found = await page.evaluate(async ({ type, pull }) => {
        const s = window.s6!;
        s.fabric(type);
        await s.restart();
        s.fabric(type);
        await s.pull({ ...pull, amount: 0.1 }, 40);
        const untorn = (await s.threads()).length;
        await s.pull({ ...pull, amount: 1.2 }, 120);
        const first = await s.measureThreads();
        const before = (await s.damage()).dead.length;
        await s.cut([0.55, -0.14], [1.15, -0.06]);
        await s.frames(120);
        const second = (await s.threads()).length;
        const torn = (await s.damage()).dead.length - before;
        await s.undo();
        await s.frames(30);
        const undone = (await s.threads()).length;
        await s.undo();
        await s.undo();
        await s.frames(10);
        return { untorn, first, second, torn, undone, mended: (await s.threads()).length };
      }, { type, pull: PULL });
      console.log('threads', type, JSON.stringify(found));
      const { first } = found;
      expect(found.untorn, `${type}: threads on whole cloth`).toBe(0);
      expect(first.count, `${type}: threads of a rip`).toBeGreaterThan(8);
      expect(first.finite).toBe(true);
      expect(first.nearest, `${type}: distance of the nearest thread point from the object`).toBeGreaterThan(0.004);
      expect(first.uneven, `${type}: how far a piece is from its share of the length`).toBeLessThan(0.1);
      // The lengths of TEAR_CHARACTERS, give or take a tenth.
      expect(first.shortest).toBeGreaterThan(0.9 * 0.025);
      expect(first.longest).toBeLessThan(1.1 * 0.1);
      expect(found.second, `${type}: a second rip adds threads`).toBeGreaterThan(first.count);
      expect(Math.abs(found.undone - first.count), `${type}: one undo leaves those of the first rip`).toBeLessThan(5);
      expect(found.mended, `${type}: threads after all is undone`).toBe(0);
    }
    const none = await page.evaluate(async (pull) => {
      const s = window.s6!;
      s.fabric('latex');
      await s.restart();
      s.fabric('latex');
      await s.pull({ ...pull, amount: 1.2 }, 120);
      return { threads: (await s.threads()).length, dead: (await s.damage()).dead.length };
    }, PULL);
    expect(none.dead).toBeGreaterThan(10);
    expect(none.threads, 'latex has no threads').toBe(0);
    await noErrors();
  });

  test('a rip of nylon is a long narrow ladder that keeps its rungs', async ({ page }) => {
    const noErrors = await open(page);
    const found = await page.evaluate(async (pull) => {
      const s = window.s6!;
      s.fabric('nylon');
      await s.restart();
      s.fabric('nylon');
      await s.pull({ ...pull, amount: 1.2 }, 120);
      return s.ladder();
    }, PULL);
    console.log('ladder', JSON.stringify(found));
    expect(found.rows, 'rows that the run covers').toBeGreaterThanOrEqual(12);
    expect(found.columns, 'columns that the run covers').toBeLessThanOrEqual(5);
    expect(found.rungs, 'rungs that are left').toBeGreaterThan(found.rows / 5);
    await noErrors();
  });

  test('tear strength 0 and 1, slow motion and a new object in the middle of a rip', async ({ page }) => {
    test.setTimeout(300_000);
    const noErrors = await open(page);
    const found = await page.evaluate(async (pull) => {
      const s = window.s6!;
      const rip = async (patch: Parameters<typeof s.fabric>[1], stretch = 1) => {
        s.fabric('knit', patch);
        await s.restart();
        s.fabric('knit', patch);
        await s.pull({ ...pull, amount: 1.2, ramp: pull.ramp * stretch, hold: pull.hold * stretch }, 120 * stretch);
        return { dead: (await s.damage()).dead.length, finite: await s.finite(), threads: (await s.threads()).length };
      };
      const weak = await rip({ 'fabric.tearStrength': 0 });
      const strong = await rip({ 'fabric.tearStrength': 1 });
      s.set({ 'world.timeScale': 0.25 });
      const slow = await rip({}, 4);
      s.set({ 'world.timeScale': 1 });
      s.fabric('knit');
      await s.restart();
      s.fabric('knit');
      await s.grab({ ...pull, amount: 1.2 });
      await s.pullFrames(45);
      const before = (await s.threads()).length;
      await s.load('vase', 'high');
      await s.pullFrames(10);
      await s.release(60);
      const swapped = { dead: (await s.damage()).dead.length, threads: (await s.threads()).length, finite: await s.finite() };
      return { weak, strong, slow, before, swapped };
    }, PULL);
    console.log('edges', JSON.stringify(found));
    expect(found.weak.dead, 'the weakest knit').toBeGreaterThan(found.strong.dead);
    expect(found.slow.dead, 'torn cells in slow motion').toBeGreaterThan(10);
    expect([found.weak.finite, found.strong.finite, found.slow.finite, found.swapped.finite]).not.toContain(false);
    expect(found.before).toBeGreaterThan(0);
    expect(found.swapped, 'a new object is whole').toMatchObject({ dead: 0, threads: 0 });
    await noErrors();
  });

  test('the low tier holds no more threads than its limit', async ({ page }) => {
    test.setTimeout(300_000);
    const console: string[] = [];
    page.on('pageerror', (error) => console.push(error.message));
    await page.goto(server.url);
    await page.waitForFunction(() => window.s6 !== undefined);
    const found = await page.evaluate(async () => {
      const s = window.s6!;
      await s.load('knot', 'low');
      s.fabric('knit');
      await s.restart();
      s.fabric('knit');
      let most = 0;
      for (let i = 0; i < 9; i++) {
        const y = -0.8 + 0.2 * i;
        await s.cut([-1.2, y], [1.2, y + 0.1], 30);
        await s.frames(90);
        most = Math.max(most, (await s.threads()).length);
      }
      return { most, pieces: await s.threadPieces(), finite: await s.finite() };
    });
    test.info().annotations.push({ type: 'low tier', description: JSON.stringify(found) });
    globalThis.console.log('low', JSON.stringify(found));
    expect(found.most).toBeGreaterThan(20);
    expect(found.pieces, 'pieces that are drawn, 7 for each of at most 128 threads').toBeLessThanOrEqual(128 * 7);
    expect(found.finite).toBe(true);
    expect(console).toEqual([]);
  });
});
