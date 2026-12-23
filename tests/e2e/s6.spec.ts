// Part S6: tearing, cutting and undo, through the real interface.

import { expect, test, type Page } from '@playwright/test';
import { FABRIC_TYPES } from '../../src/contracts/settings';
import type { AppServer } from '../helpers/server';
import { startTearingServer } from './s6/server';

const PULL = { direction: [1, 0.15, 0.6], ramp: 45, hold: 30 } as const;
/** Pull lengths that are tried until the fabric gives. */
const UNTIL = [0.6, 1, 1.5, 2.2, 3];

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
});
