// All seven gates of ARCHITECTURE.md section 6 on the complete prototype, and its screenshots. Numbers
// go to proto/results.p2.json; proto/RESULTS.md reads them.

import { copyFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { Disc, Shape } from '../../proto/block';
import { TIERS } from '../../proto/config';
import { viewProjection, type Camera } from '../../proto/render/camera';
import { ROPE_FALL, TOP } from '../../proto/script';
import type { FluidId } from '../../proto/sim/fluidParams';
import { g1, g2, g3, g4, g7 } from './gates';
import { advance, ALIVE, count, fabric, NEAR_FABRIC, open, particles, play, recorder, setup, springCount, useServer } from './harness';
import { hangingReach, heightOnPatch, rowWidths, variation, type Patch } from './p2Measures';

const record = recorder(fileURLToPath(new URL('../../proto/results.p2.json', import.meta.url)));
const SHOTS = fileURLToPath(new URL('../../artifacts/shots/p2/', import.meta.url));
const SHOT_COPIES = join(tmpdir(), 'opencode', 'fluid-fabric', 'p2');
const WIDTH = 1920;
const HEIGHT = 1080;
const PATCH: Patch = { size: 0.6, vertices: 48 };
const SPACING = TIERS.high.particleSpacing;

test.use({ viewport: { width: WIDTH, height: HEIGHT } });
useServer();

for (const tier of ['high', 'medium'] as const) {
  // Ink is the default; glue has the most springs.
  for (const fluid of ['ink', 'glue'] as const) {
    test(`G1 speed, ${tier}, ${fluid}`, ({ page }) => g1(page, record, tier, fluid));
  }
}
for (const fluid of ['ink', 'glue'] as const) {
  test(`G2 no leaks through closed latex while dragged, ${fluid}`, ({ page }) => g2(page, record, fluid));
}
test('G3 net passes fluid, fine net holds it', ({ page }) => g3(page, record, 'ink'));
test('G4 ink moves a stretched span and lets it return', ({ page }) => g4(page, record, 'ink'));

/** Pixel of a world point in a picture of the test viewport. */
function pixel(camera: Camera, point: readonly [number, number, number]): [number, number] {
  const { matrix } = viewProjection(camera, WIDTH / HEIGHT);
  const clip = [0, 1, 3].map((row) => matrix[row]! * point[0] + matrix[4 + row]! * point[1] + matrix[8 + row]! * point[2] + matrix[12 + row]!);
  return [Math.round(((clip[0]! / clip[2]!) * 0.5 + 0.5) * WIDTH), Math.round((0.5 - (clip[1]! / clip[2]!) * 0.5) * HEIGHT)];
}

for (const fluid of ['ink', 'glue'] as const) {
  test(`G5 a falling rope, ${fluid}`, async ({ page }) => {
    const { adapter, noErrors } = await open(page);
    await setup(page, { tier: 'high', scene: 'patch', fabric: 'latex', netSize: 0.085, fluid });
    await advance(page, 120);
    await play(page, 'rope');
    await advance(page, 90);
    const camera: Camera = { eye: [0, 0.25, 1], target: [0, 0.22, 0], fov: 40 };
    // The middle 60% of the fall, from the nozzle down to the patch at rest height.
    const [left, top] = pixel(camera, [-0.1, 0.8 * ROPE_FALL, 0]);
    const [right, bottom] = pixel(camera, [0.1, 0.2 * ROPE_FALL, 0]);
    const rectangle = [left, top, right - left, bottom - top] as const;
    const variations: number[] = [];
    const narrowest: number[] = [];
    const widest: number[] = [];
    const means: number[] = [];
    for (let frame = 0; frame < 60; frame++) {
      await advance(page, 1);
      const widths = rowWidths(await page.evaluate(async ([c, r]) => {
        await window.__proto!.capture(c);
        return Array.from(await window.__proto!.fluidDepth(...r), (depth) => (depth < 1e5 ? 1 : 0));
      }, [camera, rectangle] as const), rectangle[2]);
      variations.push(variation(widths));
      narrowest.push(Math.min(...widths));
      widest.push(Math.max(...widths));
      means.push(widths.reduce((a, b) => a + b, 0) / widths.length);
    }
    const result = {
      adapter, frames: variations.length, rows: rectangle[3], worstVariation: Math.max(...variations),
      meanVariation: variations.reduce((a, b) => a + b, 0) / variations.length,
      narrowestRowPixels: Math.min(...narrowest), widestRowPixels: Math.max(...widest), meanWidthPixels: means.reduce((a, b) => a + b, 0) / means.length,
      emitted: await page.evaluate(() => window.__proto!.emitted()),
    };
    await record(`g5_${fluid}`, result);
    await noErrors();
    expect(result.rows).toBeGreaterThan(200);
    // A rope was measured, not an empty picture or a sheet that fills the window.
    expect(result.meanWidthPixels).toBeGreaterThan(20);
    expect(result.widestRowPixels).toBeLessThan(rectangle[2]);
    expect(result.narrowestRowPixels, 'a gap in the rope').toBeGreaterThan(0);
    expect(result.worstVariation).toBeLessThanOrEqual(0.15);
  });
}

/** Living positions and fabric of the current scene. */
async function state(page: Page) {
  const [{ alive }, surface] = [await particles(page), await fabric(page)];
  return { alive, surface };
}

async function patchScene(page: Page, fluid: FluidId) {
  await setup(page, { tier: 'high', scene: 'patch', fabric: 'latex', netSize: 0.085, fluid });
  await advance(page, 120);
}

const spawn = (page: Page, ...shapes: Shape[]) => page.evaluate((s) => window.__proto!.spawn(...s), shapes);

test('G6 a jelly ball keeps its shape and a water ball spreads', async ({ page }) => {
  const { adapter, noErrors } = await open(page);
  const radius = 0.09;
  const runs: Record<string, { particles: number; startHeight: number; height: number; kept: number; springs: number }> = {};
  for (const fluid of ['jelly', 'water'] as const) {
    await patchScene(page, fluid);
    const count = await spawn(page, { centre: [0, radius + 0.5 * SPACING, 0], radius });
    const start = await state(page);
    const startHeight = heightOnPatch(start.alive, start.surface, PATCH);
    await advance(page, 120);
    const after = await state(page);
    const height = heightOnPatch(after.alive, after.surface, PATCH);
    runs[fluid] = { particles: after.alive.length / 4, startHeight, height, kept: height / startHeight, springs: await springCount(page) };
    expect(after.alive.length / 4).toBe(count);
  }
  await record('g6_ball', { adapter, radius, ...runs });
  await noErrors();
  expect(runs['jelly']!.springs, 'the jelly holds together by springs').toBeGreaterThan(runs['jelly']!.particles);
  expect(runs['jelly']!.kept).toBeGreaterThanOrEqual(0.7);
  expect(runs['water']!.kept).toBeLessThanOrEqual(0.15);
});

/** Spawns a drop of glue that hangs under the patch: a flat pool against the cloth with a ball under its middle. */
async function hangDrip(page: Page): Promise<number> {
  const surface = await fabric(page);
  const middle = (PATCH.vertices / 2) * PATCH.vertices + PATCH.vertices / 2;
  const top = surface[middle * 4 + 1]! - 0.5 * SPACING;
  const pool: Disc = { top: [0, top, 0], radius: 0.12, layers: 3 };
  const drop = 0.045;
  return spawn(page, pool, { centre: [0, top - pool.layers * SPACING - drop + 0.01, 0], radius: drop });
}

test('G6 a glue string reaches far before it breaks', async ({ page }) => {
  const { adapter, noErrors } = await open(page);
  await patchScene(page, 'glue');
  const spawned = await hangDrip(page);
  const reach: number[] = [];
  const lowest: number[] = [];
  const onCloth: number[] = [];
  for (let sample = 0; sample < 30; sample++) {
    const { flags, position } = await particles(page);
    const springs = new Uint32Array(await page.evaluate(async () => Array.from(await window.__proto!.springs())));
    const alive = flags.map((f) => f & ALIVE);
    reach.push(hangingReach(position, alive, springs, await fabric(page), PATCH, SPACING));
    lowest.push(Math.min(0, ...alive.map((a, i) => (a ? position[i * 4 + 1]! : 0))));
    onCloth.push(count(flags, ALIVE | NEAR_FABRIC));
    await advance(page, 4);
  }
  const longest = Math.max(...reach);
  // Broken: what hangs is far shorter than it was, while the drop has fallen on.
  const brokeAt = reach.findIndex((r, i) => i > reach.indexOf(longest) && r < 0.5 * longest);
  const result = {
    adapter, particles: spawned, longest, brokeAfterSeconds: (brokeAt * 4) / 60, onClothAfterBreak: onCloth[brokeAt] ?? 0,
    reachEachSample: reach, lowestEachSample: lowest, onClothEachSample: onCloth,
  };
  await record('g6_string', result);
  await noErrors();
  expect(reach[0]!, 'the drip starts short').toBeLessThan(0.15);
  expect(longest).toBeGreaterThanOrEqual(0.3);
  expect(brokeAt, 'the string breaks').toBeGreaterThan(0);
  expect(lowest[brokeAt]!, 'the drop fell past the string').toBeLessThan(-longest);
  // A string parts somewhere and leaves glue behind. A drip that lets go of the cloth whole is not one.
  expect(result.onClothAfterBreak, 'glue left on the cloth').toBeGreaterThan(0);
});

for (const [kind, fluid] of [['fishnet', 'ink'], ['latex', 'ink'], ['fishnet', 'glue'], ['latex', 'jelly']] as const) {
  test(`G7 stable for 60 s, ${kind}, ${fluid}`, ({ page }) => g7(page, record, kind, fluid));
}

interface Shot {
  readonly name: string;
  readonly fluid: FluidId;
  readonly camera: Camera;
  /** Brings the scene to the moment of the picture. */
  readonly arrange: (page: Page) => Promise<unknown>;
  readonly scene: 'knot' | 'patch';
  readonly fabric: 'latex' | 'fishnet';
}

const above = (x: number, y: number, z: number): [number, number, number] => [TOP.point[0] + x, TOP.point[1] + y, TOP.point[2] + z];
const ROPE_VIEW: Camera = { eye: above(0.25, 0.4, 1.35), target: above(0, 0.18, 0), fov: 40 };
const pour = (frames: number) => async (page: Page) => {
  await play(page, 'highPour');
  await advance(page, frames);
};

const SHOTS_TAKEN: readonly Shot[] = [
  ...(['ink', 'glue', 'water'] as const).map((fluid) => ({
    name: `rope-${fluid}`, fluid, camera: ROPE_VIEW, arrange: pour(150), scene: 'knot' as const, fabric: 'latex' as const,
  })),
  // Close enough that the rope is about a third of the picture height across, where beads would show.
  { name: 'rope-ink-close', fluid: 'ink', camera: { eye: above(0, 0.25, 0.22), target: above(0, 0.25, 0), fov: 40 }, arrange: pour(150), scene: 'knot', fabric: 'latex' },
  {
    name: 'jelly-on-patch', fluid: 'jelly', camera: { eye: [0.25, 0.3, 0.6], target: [0, 0.04, 0], fov: 40 }, scene: 'patch', fabric: 'latex',
    arrange: async (page) => {
      await spawn(page, { centre: [0, 0.09 + 0.5 * SPACING, 0], radius: 0.09 });
      await advance(page, 120);
    },
  },
  {
    name: 'glue-string', fluid: 'glue', camera: { eye: [0.35, -0.12, 0.9], target: [0, -0.17, 0], fov: 40 }, scene: 'patch', fabric: 'latex',
    arrange: async (page) => {
      await hangDrip(page);
      await advance(page, 24);
    },
  },
  {
    name: 'net-to-object', fluid: 'ink', camera: { eye: above(0.3, 0.35, 0.8), target: above(0, -0.05, 0), fov: 40 }, scene: 'knot', fabric: 'fishnet',
    arrange: async (page) => {
      await play(page, 'pour');
      await advance(page, 240);
    },
  },
];

test('screenshots', async ({ page }) => {
  const { noErrors } = await open(page);
  await mkdir(SHOTS, { recursive: true });
  await mkdir(SHOT_COPIES, { recursive: true });
  for (const shot of SHOTS_TAKEN) {
    await setup(page, { tier: 'high', scene: shot.scene, fabric: shot.fabric, netSize: 0.085, fluid: shot.fluid });
    await advance(page, 60);
    await shot.arrange(page);
    await page.evaluate((camera) => window.__proto!.capture(camera), shot.camera);
    await page.screenshot({ path: `${SHOTS}${shot.name}.png` });
    await copyFile(`${SHOTS}${shot.name}.png`, join(SHOT_COPIES, `${shot.name}.png`));
  }
  await noErrors();
});
