// Part S2: the GPU bridge, the fabric solver on every object, its tools, and the fabric in the app.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { openObj, watertightGlb } from '../unit/s1/testFiles';
import { startBridgeServer } from './s2/server';
import type { TestObject } from './s2/sim';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s2/', import.meta.url));
const BUILT_IN = ['knot', 'sphere', 'vase', 'balloonDog', 'statue'] as const;

const OBJECTS: readonly { name: string; object: TestObject }[] = [
  ...BUILT_IN.map((kind) => ({ name: kind as string, object: kind as TestObject })),
  { name: 'uploaded GLB', object: { name: 'column.glb', bytes: [...new Uint8Array(watertightGlb())] } },
  { name: 'open OBJ', object: { name: 'bowl.obj', bytes: [...new TextEncoder().encode(openObj())] } },
];
/** Length over rest length above which part S6 breaks a thread at the default tear strength. */
const TEAR_STRETCH = 1.15 + 2.2 * 0.45;

test.describe('simulation', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startBridgeServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });

  async function open(page: Page, path: string) {
    const errors = collectErrors(page);
    await page.goto(`${server.url}${path}`);
    return errors;
  }

  test('bridge: three.js draws what raw compute wrote', async ({ page }) => {
    const errors = await open(page, 'index.html');
    await page.waitForFunction(() => window.bridge !== undefined);
    const colours = await page.evaluate(() => window.bridge!.draw([
      [-0.5, 0.35], // the triangle
      [0.2, 0.5], [0.5, 0.5], [0.8, 0.5], // three instances of the indirect quad
      [-0.6, -0.5], [-0.4, -0.5], // the two halves of the 2D texture
      [0.25, -0.5], [0.75, -0.5], // the near and the far slice of the 3D texture
      [-0.95, -0.95], // nothing
    ]));
    const [red, green, blue, white, magenta, yellow, black] =
      [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [255, 0, 255], [255, 255, 0], [0, 0, 0]];
    expect(colours).toEqual([red, green, green, green, blue, white, magenta, yellow, black]);
    expect(await page.evaluate(() => window.bridge!.destroy()), 'live buffers').toBe(0);
    expect([...errors, ...(await page.evaluate(() => window.bridge!.errors))]).toEqual([]);
  });

  async function openFabric(page: Page, object: TestObject) {
    const errors = await open(page, 'sim.html');
    await page.waitForFunction(() => window.s2 !== undefined);
    await page.evaluate((o) => window.s2!.load(o), object);
    return async () => expect([...errors, ...(await page.evaluate(() => window.s2!.errors))]).toEqual([]);
  }

  for (const { name, object } of OBJECTS) {
    test(`fabric on the ${name} rests, stretches under a grab and returns`, async ({ page }) => {
      test.setTimeout(120_000);
      const noErrors = await openFabric(page, object);
      const measured = await page.evaluate(async () => {
        const s2 = window.s2!;
        const alive = await s2.cellMap();
        const restingDepth = await s2.deepest();
        await s2.takeSnapshot();
        await s2.frames(120);
        const restDrift = await s2.farthestMove();

        // Pull one point 0.4 units straight out, hold it, and let go.
        const grabbed = await s2.press('grab');
        const out = grabbed.position.map((p, k) => p + 0.4 * grabbed.normal[k]!) as [number, number, number];
        await s2.drag(grabbed.position, out, grabbed.facing, 30);
        await s2.frames(60);
        const offTarget = await s2.vertexDistance(grabbed.vertex, out);
        const area = await s2.areaBeside(grabbed.vertex, 1);
        const pulledDepth = await s2.deepest();
        s2.release('grab');
        await s2.frames(120);
        const afterPull = await s2.farthestMove();

        // Drag a point into the object and across it, and look for vertices below the surface on the way.
        const pushed = await s2.press('grab');
        const into = (side: number) => pushed.position.map(
          (p, k) => p - 0.4 * pushed.normal[k]! + side * pushed.side[k]!,
        ) as [number, number, number];
        let dragDepth = 0;
        let from = pushed.position;
        for (const to of [into(0.4), into(-0.4)]) {
          for (let part = 1; part <= 4; part++) {
            const at = (share: number) => from.map((f, k) => f + (to[k]! - f) * share) as [number, number, number];
            await s2.drag(at((part - 1) / 4), at(part / 4), pushed.facing, 8);
            dragDepth = Math.max(dragDepth, await s2.deepest());
          }
          from = to;
        }
        s2.release('grab');
        await s2.frames(120);
        const afterDrag = await s2.farthestMove();
        const hit = grabbed.hit;
        return {
          alive, restingDepth, restDrift, offTarget, area, pulledDepth, afterPull, dragDepth, afterDrag,
          hitTarget: hit.target, hitOff: Math.hypot(...hit.position.map((p, k) => p - grabbed.position[k]!)),
        };
      });

      const limits = JSON.stringify(measured, (_, value) => (typeof value === 'number' ? +value.toFixed(5) : value));
      console.log(`${name}: ${limits}`);
      expect(measured.alive, 'every cell is alive').toBe(true);
      expect(measured.restDrift, 'movement at rest in 120 frames').toBeLessThan(0.002);
      expect(measured.hitTarget).toBe('fabric');
      expect(measured.hitOff, 'pointerHit at the pressed point').toBeLessThan(0.02);
      expect(measured.offTarget, 'grabbed vertex from its target').toBeLessThan(0.05);
      expect(measured.area, 'area ratio beside the grabbed vertex').toBeGreaterThan(1.5);
      expect(measured.afterPull, 'from rest 2 s after a pull').toBeLessThan(0.005);
      expect(measured.afterDrag, 'from rest 2 s after a drag into the object').toBeLessThan(0.005);
      for (const key of ['restingDepth', 'pulledDepth', 'dragDepth'] as const) {
        expect(measured[key], key).toBeLessThanOrEqual(0.005);
      }
      await noErrors();
    });
  }

  for (const tier of ['high', 'medium'] as const) {
    test(`a pull makes a broad tent on the knot, tier ${tier}`, async ({ page }) => {
      test.setTimeout(120_000);
      const errors = await open(page, `sim.html?tier=${tier}`);
      await page.waitForFunction(() => window.s2 !== undefined);
      const measured = [];
      for (const height of [0.1, 0.2, 0.4]) {
        measured.push(await page.evaluate(async (h) => {
          const s2 = window.s2!;
          await s2.load('knot');
          const rest = await s2.restLengths();
          await s2.takeSnapshot();
          const grabbed = await s2.press('grab');
          const out = grabbed.position.map((p, k) => p + h * grabbed.normal[k]!) as [number, number, number];
          await s2.drag(grabbed.position, out, grabbed.facing, 30);
          await s2.frames(60);
          const shape = await s2.tentShape(grabbed.vertex, grabbed.normal, h);
          const stretch = await s2.highestStretch(rest);
          s2.release('grab');
          await s2.frames(1);
          return { ...shape, stretch };
        }, height));
      }
      console.log(`tent ${tier}: ${JSON.stringify(measured, (_, v) => (typeof v === 'number' ? +v.toFixed(3) : v))}`);
      const [short, middle, long] = measured as [typeof measured[0], typeof measured[0], typeof measured[0]];
      expect(long.halfWidth, 'width at half height').toBeGreaterThan(0.12);
      expect(long.topWidth, 'width at 90% of the height').toBeGreaterThan(0.03);
      expect(long.base, 'base along the tube').toBeGreaterThan(0.45);
      expect(long.area, 'highest area ratio').toBeLessThan(8);
      expect(long.areas[0], 'area ratio at the tip').toBeGreaterThan(0.95 * long.area);
      long.areas.slice(1).forEach((a, i) => expect(a - long.areas[i]!, 'area ratio falls from the tip').toBeLessThan(0.1));
      expect(long.areas.at(-1)!, 'area ratio away from the tip').toBeLessThan(long.areas[0]! - 0.2);
      // Threads pass the tear limit as the pull grows, not at the first touch.
      expect(short.stretch).toBeLessThan(TEAR_STRETCH);
      expect(middle.stretch).toBeGreaterThan(short.stretch);
      expect(long.stretch).toBeGreaterThan(middle.stretch);
      expect(long.stretch).toBeLessThan(3.5);
      expect([...errors, ...(await page.evaluate(() => window.s2!.errors))]).toEqual([]);
    });
  }

  test('poke and blow move the fabric, which returns', async ({ page }) => {
    const noErrors = await openFabric(page, 'balloonDog');
    const measured = await page.evaluate(async () => {
      const s2 = window.s2!;
      await s2.takeSnapshot();
      const moved: Record<string, number> = {};
      for (const tool of ['poke', 'blow'] as const) {
        // Where the fabric spans a gap, because where it lies on the object it cannot move inward.
        await s2.press(tool, 'loosest');
        await s2.frames(45);
        moved[tool] = await s2.farthestMove();
        moved[`${tool}Depth`] = await s2.deepest();
        s2.release(tool);
        await s2.frames(120);
        moved[`${tool}After`] = await s2.farthestMove();
      }
      return moved;
    });
    console.log(`tools: ${JSON.stringify(measured)}`);
    for (const tool of ['poke', 'blow']) {
      expect(measured[tool], `${tool} moves the fabric`).toBeGreaterThan(0.01);
      expect(measured[`${tool}Depth`], `${tool} depth`).toBeLessThanOrEqual(0.005);
      expect(measured[`${tool}After`], `from rest after ${tool}`).toBeLessThan(0.005);
    }
    await noErrors();
  });

  test('pause, slow motion and reset', async ({ page }) => {
    const noErrors = await openFabric(page, 'knot');
    const measured = await page.evaluate(async () => {
      const s2 = window.s2!;
      await s2.takeSnapshot();
      const grabbed = await s2.press('grab');
      const out = grabbed.position.map((p, k) => p + 0.4 * grabbed.normal[k]!) as [number, number, number];
      await s2.drag(grabbed.position, out, grabbed.facing, 30);
      await s2.frames(30);
      const pulled = await s2.farthestMove();
      s2.reset();
      s2.step(undefined, undefined, 0);
      await s2.settle();
      const reset = await s2.farthestMove();

      // Pause while a pull is under way.
      const again = await s2.press('grab');
      s2.step({
        tool: 'grab', phase: 'move', direction: again.facing,
        origin: again.position.map((p, k) => p + 0.4 * again.normal[k]! - 2 * again.facing[k]!) as [number, number, number],
      });
      await s2.settle();
      await s2.takeSnapshot();
      s2.step(undefined, undefined, 0);
      await s2.settle();
      const pausedTicks = s2.stats().ticksLastFrame;
      const paused = await s2.farthestMove();
      s2.step(undefined, undefined, 0.25);
      await s2.settle();
      const slowTicks = s2.stats().ticksLastFrame;
      return { paused, pausedTicks, slowTicks, pulled, reset };
    });
    expect(measured.pausedTicks).toBe(0);
    expect(measured.paused, 'nothing moves while paused').toBeLessThan(1e-6);
    expect(measured.slowTicks, 'slow motion keeps the tick rate').toBe(2);
    expect(measured.pulled).toBeGreaterThan(0.1);
    expect(measured.reset, 'from rest after reset').toBeLessThan(1e-6);
    await noErrors();
  });

  test('20 loads of an object leave the number of buffers as it was', async ({ page }) => {
    test.setTimeout(300_000);
    const noErrors = await openFabric(page, 'knot');
    const measured = await page.evaluate(async () => {
      const s2 = window.s2!;
      const before = s2.liveBuffers();
      for (let i = 0; i < 20; i++) {
        await s2.load(i % 2 === 0 ? 'sphere' : 'knot');
        await s2.frames(2);
      }
      const after = s2.liveBuffers();
      const { generation } = s2.outputs();
      s2.dispose();
      return {
        before, after, generation, disposed: s2.liveBuffers(),
        rebinds: s2.events.filter((event) => event.startsWith('outputsChanged')).length,
        undo: s2.events.filter((event) => event === 'undoDepth 0').length,
      };
    });
    console.log(`buffers: ${JSON.stringify(measured)}`);
    expect(measured.after).toBe(measured.before);
    expect(measured.before).toBeGreaterThan(0);
    expect(measured.disposed).toBe(0);
    expect([measured.generation, measured.rebinds, measured.undo]).toEqual([21, 20, 20]);
    await noErrors();
  });
});

test.describe('app', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startProductionServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });

  async function shoot(page: Page, name: string) {
    const url = await page.evaluate(() => window.__fluidFabric!.capture());
    await mkdir(SHOTS, { recursive: true });
    await writeFile(`${SHOTS}${name}.png`, Buffer.from(url.split(',')[1]!, 'base64'));
  }

  test('shows the fabric on every object and a tent under a grab', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    const noErrors = async (step: string) =>
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))], step).toEqual([]);
    await page.goto(`${server.url}?test=1&tier=high`);
    await page.waitForFunction(() => window.__fluidFabric !== undefined);
    await page.evaluate(() => window.__fluidFabric!.ready);
    expect(await page.evaluate(() => window.__fluidFabric!.simulation.kind)).toBe('gpu');
    // The knot comes last, so that it is loaded anew and stays for the tent.
    for (const kind of ['sphere', 'vase', 'balloonDog', 'statue', 'knot'] as const) {
      await page.evaluate(async (k) => {
        window.__fluidFabric!.patchSettings({ 'object.kind': k });
        await window.__fluidFabric!.advance(40);
      }, kind);
      await noErrors(kind);
      // The app keeps its loading message up for a few seconds; any other message is a failure.
      const notices = await page.locator('#notice:visible p').allTextContents();
      expect(notices.filter((text) => !text.startsWith('Preparing the scene')), kind).toEqual([]);
      await shoot(page, `rest-${kind}`);
    }

    // Grab the point of the fabric that is farthest toward the front right, and pull it out along its normal.
    await page.evaluate(async () => {
      const hook = window.__fluidFabric!;
      const simulation = hook.simulation;
      const positions = await simulation.readback('fabric.position');
      const normals = await simulation.readback('fabric.normal');
      let vertex = 0;
      const reach = (v: number) => positions[v * 4]! + positions[v * 4 + 2]!;
      for (let v = 1; v < positions.length / 4; v++) if (reach(v) > reach(vertex)) vertex = v;
      const p = [0, 1, 2].map((k) => positions[vertex * 4 + k]!);
      const n = [0, 1, 2].map((k) => normals[vertex * 4 + k]!);
      // Across the normal and flat, so that the pull is seen from the side.
      const length = Math.hypot(n[2]!, n[0]!);
      const facing = [n[2]! / length, 0, -n[0]! / length] as [number, number, number];
      const frame = (phase: 'down' | 'move', origin: number[], direction: number[]) => simulation.step({
        deltaSeconds: 1 / 60, timeScale: 1, gravity: [0, -hook.getSettings()['world.gravity'], 0], cameraForward: facing,
        pointers: [{
          pointerId: 1, tool: 'grab', phase, pressure: 1, origin: origin as [number, number, number],
          direction: direction as [number, number, number],
        }],
      });
      frame('down', p.map((x, k) => x + n[k]!), n.map((x) => -x));
      await hook.advance(8);
      for (let i = 1; i <= 24; i++) {
        frame('move', p.map((x, k) => x + (0.4 * n[k]! * i) / 24 - 2 * facing[k]!), facing);
        await hook.advance(1);
      }
      await hook.advance(60);
      const length2 = Math.hypot(...n);
      (window as unknown as { tent: number[][] }).tent = [p, n.map((x) => x / length2), facing];
    });
    const [p, n, facing] = await page.evaluate(() => (window as unknown as { tent: [number, number, number][] }).tent);
    const view = async (direction: number[]) => {
      const length = Math.hypot(...direction);
      await page.evaluate(([at]) => window.__fluidFabric!.setCamera(at!, [0, 0, 0]),
        [direction.map((d) => (d * 4.6) / length) as [number, number, number]]);
    };
    // Front: from where the point was pulled to, a little turned. Side: across the pull.
    await view(n!.map((x, k) => x - 0.9 * facing![k]! + (k === 1 ? 0.25 : 0)));
    await shoot(page, 'tent-front');
    await view(facing!.map((x, k) => -x + 0.15 * n![k]!));
    await shoot(page, 'tent-side');
    expect(p).toHaveLength(3);
    await noErrors('tent');
  });
});
