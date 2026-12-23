// Part S6: tearing, cutting and undo, through the real interface.

import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { FABRIC_TYPES } from '../../src/contracts/settings';
import type { AppServer } from '../helpers/server';
import { startTearingServer } from './s6/server';

const PULL = { direction: [1, 0.15, 0.6], ramp: 45, hold: 30 } as const;
/** Pull lengths that are tried until the fabric gives. */
const UNTIL = [0.6, 1, 1.5, 2.2, 3];

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s6/', import.meta.url));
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

test.describe('tearing', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startTearingServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });

  async function open(page: Page, object: 'knot' | 'sphere' = 'knot'): Promise<() => Promise<void>> {
    const console: string[] = [];
    page.on('pageerror', (error) => console.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') console.push(message.text());
    });
    await page.goto(server.url);
    await page.waitForFunction(() => window.s6 !== undefined);
    await page.evaluate(async (object) => {
      await window.s6!.load(object, 'high');
      await window.s6!.restart();
    }, object);
    return async () => expect([...console, ...(await page.evaluate(() => window.s6!.errors))]).toEqual([]);
  }

  test('a short drag tears nothing, a long one a slit that runs, and undo takes it back', async ({ page }) => {
    const noErrors = await open(page);
    const result = await page.evaluate(async (pull) => {
      const s = window.s6!;
      const whole = await s.cellMap();
      await s.pull({ ...pull, amount: 0.3 });
      const short = { ...(await s.damage()), dead: (await s.damage()).dead.length, depth: s.events.depth };
      const perFrame = await s.pull({ ...pull, amount: 1 });
      const after = await s.damage();
      const torn = { dead: after.dead.length, pieces: after.pieces, depth: s.events.depth };
      const changed = (await s.cellMap()).filter((v, i) => v !== whole[i]).length;
      const events = s.events.tears.reduce((sum, event) => sum + event.cells, 0);
      await s.undo();
      const restored = await s.cellMap();
      const undone = {
        different: restored.filter((v, i) => v !== whole[i]).length, dead: (await s.damage()).dead.length,
        torn: s.stats().tornCells, depth: s.events.depth,
      };
      return { short, perFrame, torn, changed, events, undone };
    }, PULL);
    const grows = result.perFrame.findIndex((count) => count > 0);
    const full = result.perFrame.indexOf(Math.max(...result.perFrame));
    console.log('drag', JSON.stringify({ ...result, perFrame: result.perFrame.join(' '), growsOver: full - grows + 1 }));
    expect(result.short.dead, 'dead cells after a drag of 0.3').toBe(0);
    expect(result.short.edges, 'broken threads after a drag of 0.3').toBe(0);
    expect(result.short.depth, 'undo steps after a stroke that tore nothing').toBe(0);
    expect(result.torn.dead, 'dead cells after a drag of 1.0').toBeGreaterThan(10);
    expect(full - grows + 1, 'frames over which the hole grows').toBeGreaterThanOrEqual(10);
    expect(result.torn.pieces[0]! / result.torn.dead, 'share of the dead cells in one hole').toBeGreaterThan(0.6);
    expect(result.torn.depth, 'undo steps after a rip').toBe(1);
    expect(result.changed).toBeGreaterThan(10);
    expect(result.events, 'cells that the tear events report').toBeGreaterThan(10);
    expect(result.undone, 'after undoTear').toEqual({ different: 0, dead: 0, torn: 0, depth: 0 });
    await noErrors();
  });

  test('a cut takes a line of cells out of the front and leaves the back whole', async ({ page }) => {
    const noErrors = await open(page);
    const result = await page.evaluate(async () => {
      const s = window.s6!;
      // Past the knot: nothing is cut, and nothing is there to undo.
      await s.cut([1.5, -0.5], [1.5, 0.5], 10);
      const empty = s.events.depth;
      const whole = await s.cellMap();
      await s.cut([0.55, -0.1], [1.1, -0.1]);
      await s.frames(60);
      const d = await s.damage();
      const facing = await s.deadFacing([0, 0, 1]);
      const depth = s.events.depth;
      await s.undo();
      const different = (await s.cellMap()).filter((v, i) => v !== whole[i]).length;
      return { empty, dead: d.dead.length, pieces: d.pieces, free: d.free, facing, depth, different };
    });
    console.log('cut', JSON.stringify(result));
    expect(result.empty, 'undo steps after a cut through empty air').toBe(0);
    expect(result.dead, 'cells cut').toBeGreaterThan(8);
    expect(result.pieces.length, 'separate lines').toBe(1);
    expect(result.facing, 'least share of a cut cell towards the camera').toBeGreaterThan(-0.3);
    expect(result.depth).toBe(1);
    expect(result.different, 'texels of the cell map after undo').toBe(0);
    await noErrors();
  });

  test('ink poured into a hole in latex reaches the object', async ({ page }) => {
    const noErrors = await open(page);
    const result = await page.evaluate(async () => {
      const s = window.s6!;
      s.fabric('latex');
      await s.restart();
      s.fabric('latex');
      await s.frames(30);
      const top = await s.outermost([0, 1, 0]);
      await s.pourDown(top[0], top[2], 60);
      const whole = await s.shares();
      s.reset();
      await s.frames(30);
      for (let k = -2; k <= 2; k++) await s.cutDown([top[0] - 0.12, top[2] + 0.02 * k], [top[0] + 0.12, top[2] + 0.02 * k]);
      const cells = (await s.damage()).dead.length;
      await s.pourDown(top[0], top[2], 60);
      const holed = await s.shares();
      return { top, cells, whole: whole.reachedObject, holed: holed.reachedObject, live: holed.live };
    });
    console.log('pour into hole', JSON.stringify(result));
    expect(result.cells).toBeGreaterThan(8);
    expect(result.whole, 'particles that reached the object through whole latex').toBe(0);
    expect(result.holed, 'particles that reached it through the hole').toBeGreaterThan(50);
    await noErrors();
  });

  for (const object of ['knot', 'sphere'] as const) {
    test(`every fabric on the ${object} holds a drag of 0.3 and rips when pulled far enough`, async ({ page }) => {
      const noErrors = await open(page, object);
      for (const type of FABRIC_TYPES) {
        const result = await page.evaluate(async ({ type, pull, until }) => {
          const s = window.s6!;
          s.fabric(type);
          await s.restart();
          s.fabric(type);
          await s.pull({ ...pull, amount: 0.3 }, 1);
          const short = (await s.damage()).edges;
          for (const amount of until) {
            s.reset();
            await s.frames(30);
            await s.pull({ ...pull, amount }, 1);
            const d = await s.damage();
            if (d.dead.length > 4) return { short, amount, dead: d.dead.length, pieces: d.pieces.slice(0, 4), free: d.free };
          }
          return { short, amount: null };
        }, { type, pull: PULL, until: UNTIL });
        console.log(`until rip, ${object} ${type}`, JSON.stringify(result));
        expect.soft(result.short, `${type}: broken threads after a drag of 0.3`).toBe(0);
        expect.soft(result.amount, `${type}: pull length that rips it`).not.toBeNull();
      }
      await noErrors();
    });
  }

  test('five minutes of pulling and cutting all over stay finite and stable', async ({ page }) => {
    test.setTimeout(900_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async () => {
      const s = window.s6!;
      const tally = await s.rampage(5 * 60 * 60);
      return { ...tally, finite: await s.finite() };
    });
    console.log('rampage', JSON.stringify(result));
    expect(result.frames).toBeGreaterThanOrEqual(18_000);
    expect(result.most, 'most dead cells at once').toBeGreaterThan(100);
    expect(result.finite).toBe(true);
    await noErrors();
  });

  test('pictures of a rip, a cut and a pour into a hole', async ({ page }) => {
    test.setTimeout(600_000);
    const noErrors = await open(page);
    // One pull on the net over time, from a camera that looks at where it will rip.
    const camera = await page.evaluate(async (pull) => {
      const s = window.s6!;
      await s.pull({ ...pull, amount: 1 }, 90);
      const camera = await s.aim(2.1, 0.5);
      s.reset();
      await s.frames(60);
      return camera;
    }, PULL);
    await page.evaluate((pull) => window.s6!.grab({ ...pull, amount: 1 }), PULL);
    for (const [index, frames] of [40, 14, 21].entries()) {
      await shoot(`tear-${index + 1}`, await page.evaluate(async ([frames, camera]) => {
        await window.s6!.pullFrames(frames);
        return window.s6!.view(...camera);
      }, [frames, camera] as const));
    }
    await shoot('tear-4', await page.evaluate(async (camera) => {
      await window.s6!.release(90);
      return window.s6!.view(...camera);
    }, camera));

    // Each of the other fabrics after its own rip, and a rim from close by.
    for (const type of ['latex', 'nylon', 'knit', 'lace'] as const) {
      const [wide, close] = await page.evaluate(async ({ type, pull }) => {
        const s = window.s6!;
        s.fabric(type);
        await s.restart();
        s.fabric(type);
        await s.pull({ ...pull, amount: 1.2 }, 90);
        return [s.view(...(await s.aim(1.6, 0))), s.view(...(await s.aim(0.65, 0.5)))] as const;
      }, { type, pull: PULL });
      await shoot(`tear-${type}`, wide);
      if (type === 'latex') await shoot('curl-and-threads', close);
      else await shoot(`rim-${type}`, close);
    }

    const [cut, open_] = await page.evaluate(async () => {
      const s = window.s6!;
      s.fabric('latex');
      await s.restart();
      s.fabric('latex');
      await s.frames(30);
      const eye = [1.5, 0.15, 1.5] as const;
      const at = [0.75, -0.1, 0.2] as const;
      await s.cut([0.7, -0.12], [0.98, -0.08], 16);
      const cut = s.view(eye, at);
      await s.frames(60);
      return [cut, s.view(eye, at)] as const;
    });
    await shoot('cut', cut);
    await shoot('cut-open', open_);

    await shoot('pour-into-hole', await page.evaluate(async () => {
      const s = window.s6!;
      await s.restart();
      s.fabric('latex');
      await s.frames(30);
      const top = await s.outermost([0, 1, 0]);
      for (let k = -3; k <= 3; k++) await s.cutDown([top[0] - 0.14, top[2] + 0.02 * k], [top[0] + 0.14, top[2] + 0.02 * k]);
      await s.pourDown(top[0], top[2], 90, 12);
      return s.view([top[0] + 0.7, top[1] + 0.85, top[2] + 1], [top[0], top[1] - 0.15, top[2]]);
    }));
    await noErrors();
  });
});
