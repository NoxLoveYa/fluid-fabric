import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { PRESETS } from '../../src/app/presets';
import { encodeLink } from '../../src/app/share';
import { defaultSettings, FABRIC_TYPES, type FabricType, type SettingsPatch } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { advance, look, open, patch, show, type Backend, type Place, type TestServer } from './f3/page';
import { glb, box } from '../unit/s1/testFiles';
import { startServer } from './f4/page';
import { drag, save } from './f8/page';

/** A checkout from before this part. With it, the realistic style is compared with what it was. */
const BEFORE = process.env.F8_BEFORE;
/** On WebGL2 the driver draws a few pixels differently by one level, also in two runs of the same build. */
const NOISE = 20;
/** On WebGPU now and then one or two pixels at an edge change. Anything left over from the other style changes thousands. */
const FEW = 6;
const FULL_HD = { width: 1920, height: 1080 };

let server: TestServer;
let app: AppServer;
let before: TestServer | undefined;
test.beforeAll(async () => {
  [server, app] = await Promise.all([startServer(), startProductionServer()]);
  if (BEFORE) {
    const page = (await import(pathToFileURL(join(resolve(BEFORE), 'tests/e2e/f4/page.ts')).href)) as { startServer: typeof startServer };
    before = await page.startServer();
  }
});
test.afterAll(() => Promise.all([server?.close(), app?.close(), before?.close()]));

const TOON = { 'style.mode': 'toon', 'post.grain': 0 } as const satisfies SettingsPatch;
const REALISTIC = { 'style.mode': 'realistic', 'post.grain': 0 } as const satisfies SettingsPatch;
const tierOf = (backend: Backend) => (backend === 'webgpu' ? 'high' : 'lite');

type Picture = { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray };
declare global {
  interface Window {
    pictures?: Record<string, Picture>;
  }
}
const keep = (page: Page, name: string) => page.evaluate(async (key) => {
  (window.pictures ??= {})[key] = await window.fluidChecks!.pixels();
}, name);
/** How many pixels of two kept pictures differ, and by how much on average, in levels of 0 to 255. */
const compare = (page: Page, a: string, b: string) => page.evaluate(([one, two]) => {
  const [first, second] = [window.pictures![one!]!, window.pictures![two!]!];
  let [pixels, sum, most] = [0, 0, 0];
  for (let i = 0; i < first.data.length; i += 4) {
    const by = Math.max(...[0, 1, 2].map((c) => Math.abs(first.data[i + c]! - second.data[i + c]!)));
    if (by) pixels++;
    sum += by;
    most = Math.max(most, by);
  }
  return { pixels, most, mean: sum / (first.data.length / 4) };
}, [a, b]);
/** The measure of F2 on the whole picture: the largest change of a block of 16 x 16 pixels between two frames of a slow turn. */
const turn = (page: Page, step: number) => page.evaluate(async (degrees) => {
  const block = 16;
  const linear = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2);
  const frames: Float32Array[] = [];
  let across = 0;
  for (let frame = 0; frame < 40; frame++) {
    const angle = 0.35 + (frame * degrees * Math.PI) / 180;
    window.__fluidFabric!.setCamera([Math.sin(angle) * 3.4, 0.7, Math.cos(angle) * 3.4], [0, 0, 0]);
    const { width, height, data } = await window.fluidChecks!.pixels();
    across = Math.floor(width / block);
    const down = Math.floor(height / block);
    const blocks = new Float32Array(across * down);
    for (let y = 0; y < down * block; y++) for (let x = 0; x < across * block; x++) {
      blocks[Math.floor(y / block) * across + Math.floor(x / block)]! += linear[data[(y * width + x) * 4 + 1]!]! / block ** 2;
    }
    frames.push(blocks);
  }
  let [most, jump, where, values] = [0, 0, 0, [0, 0]];
  for (let f = 1; f < frames.length; f++) frames[f]!.forEach((value, i) => {
    const last = frames[f - 1]![i]!;
    const change = Math.abs(value - last) / Math.max(value, last);
    if (change > most) [most, where, values] = [change, i, [last, value]];
    // What is left without the steady part of the motion.
    const next = frames[f + 1]?.[i];
    if (next !== undefined) jump = Math.max(jump, Math.abs(value - (last + next) / 2) / Math.max(value, last, next));
  });
  return { most, jump, at: [(where % across) * block, Math.floor(where / across) * block, ...values.map((v) => +v.toFixed(3))] };
}, step);
const setType = (page: Page, type: FabricType) => page.evaluate((name) => window.fluidChecks!.setType(name), type);

for (const backend of ['webgpu', 'webgl2'] as const) {
  test.describe(backend, () => {
    test('realistic looks the same after a visit to toon', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await patch(page, REALISTIC);
      for (const fluid of [0, 1]) {
        await show(page, 'hero', fluid, tierOf(backend));
        await advance(page, 2);
        await keep(page, 'first');
        await patch(page, TOON);
        await keep(page, 'toon');
        await patch(page, REALISTIC);
        await keep(page, 'back');
        const [change, left] = [await compare(page, 'first', 'toon'), await compare(page, 'first', 'back')];
        console.log(`F8 ${backend} fluid ${fluid}: toon changes ${change.mean.toFixed(1)} levels, back in realistic ${left.pixels} pixels differ, by ${left.most} levels at most`);
        expect(change.mean).toBeGreaterThan(5);
        expect(left.pixels).toBeLessThanOrEqual(backend === 'webgpu' ? FEW : NOISE);
      }
      await noErrors();
    });

    test('realistic is what it was before this part', async ({ context }) => {
      test.skip(!before, 'needs F8_BEFORE, the folder of a checkout from before F8');
      test.setTimeout(180_000);
      const shots: readonly [string, SettingsPatch, FabricType, 'hero' | 'none', number][] = [
        ...FABRIC_TYPES.map((type, i) => [type, {}, type, 'hero', i % 4] as [string, SettingsPatch, FabricType, 'hero', number]),
        ['grid and metal', { 'background.mode': 'grid', 'object.metalness': 1, 'post.bloom': 0.6 }, 'fishnet', 'none', 0],
        ['neon, blurred', { 'background.mode': 'solid', 'light.environment': 'neon', 'post.depthOfField': 0.6, 'post.toneMapping': 'agx' }, 'fishnet', 'hero', 3],
      ];
      /** Every picture of one build, from a page that is alone. */
      const picturesOf = async (from: TestServer) => {
        const page = await context.newPage();
        const { noErrors } = await open(page, from, backend);
        const pictures: Buffer[] = [];
        for (const [, settings, type, scene, fluid] of shots) {
          await setType(page, type);
          await patch(page, { 'post.grain': 0, ...settings });
          await show(page, scene, fluid, tierOf(backend));
          await advance(page, 3);
          pictures.push(Buffer.from(await page.evaluate(async () => {
            const { data } = await window.fluidChecks!.pixels();
            let text = '';
            for (let i = 0; i < data.length; i += 32_768) text += String.fromCharCode(...data.subarray(i, i + 32_768));
            return btoa(text);
          }), 'base64'));
        }
        await noErrors();
        await page.close();
        return pictures;
      };
      const [then, again, now] = [await picturesOf(before!), await picturesOf(before!), await picturesOf(server)];
      const differ = (a: Buffer, b: Buffer) => {
        let [count, most] = [0, 0];
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) (count++, (most = Math.max(most, Math.abs(a[i]! - b[i]!))));
        return { count, most };
      };
      shots.forEach(([name], i) => {
        const [noise, change] = [differ(then[i]!, again[i]!), differ(then[i]!, now[i]!)];
        console.log(`F8 ${backend} ${name}: ${change.count} of ${now[i]!.length} values differ from before, by at most ${change.most}; `
          + `two runs of the old build differ in ${noise.count}, by at most ${noise.most}`);
        expect(now[i]!.length).toBe(then[i]!.length);
        expect.soft(change.count, name).toBeLessThanOrEqual(backend === 'webgpu' ? 0 : NOISE);
        expect.soft(change.most, name).toBeLessThanOrEqual(1);
      });
    });

    test('switching the style 50 times makes nothing new', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await show(page, 'pour', 0, tierOf(backend));
      const counts = async (step: SettingsPatch) => {
        await patch(page, step);
        await advance(page, 1);
        return page.evaluate(() => window.fluidChecks!.counts());
      };
      await counts(REALISTIC);
      const first = await counts(TOON);
      const start = await counts(REALISTIC);
      for (let i = 0; i < 50; i++) await counts(i % 2 ? REALISTIC : TOON);
      const after = await counts(REALISTIC);
      console.log(`F8 ${backend} after 50 switches: ${JSON.stringify(after)}, before ${JSON.stringify(start)}, first toon ${JSON.stringify(first)}`);
      expect(after).toEqual(start);
      await noErrors();
    });

    test('each setting changes the picture', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      const plain = { ...TOON, 'style.bands': 3, 'style.outline': 0.5, 'style.outlineColor': '#17131f', 'background.mode': 'solid' } as const;
      await patch(page, plain);
      await show(page, 'hero', 0, tierOf(backend));
      await advance(page, 2);
      await keep(page, 'plain');
      const changes: Readonly<Record<string, SettingsPatch>> = {
        'two bands': { 'style.bands': 2 }, 'four bands': { 'style.bands': 4 }, 'five bands': { 'style.bands': 5 },
        'no outline': { 'style.outline': 0 }, 'wide outline': { 'style.outline': 1 }, 'red outline': { 'style.outlineColor': '#e01030' },
        halftone: { 'background.mode': 'halftone' }, 'speed lines': { 'background.mode': 'speedLines' },
      };
      const seen: string[] = [];
      for (const [name, settings] of Object.entries(changes)) {
        await patch(page, settings);
        await keep(page, 'with');
        await patch(page, plain);
        await keep(page, 'after');
        const [change, left] = [await compare(page, 'plain', 'with'), await compare(page, 'plain', 'after')];
        seen.push(`${name} ${change.mean.toFixed(2)}`);
        expect(change.mean, name).toBeGreaterThan(0.2);
        expect(left.pixels, `${name}, and back`).toBeLessThanOrEqual(backend === 'webgpu' ? FEW : NOISE);
      }
      // Both prints use both colours, in both styles.
      for (const style of [TOON, REALISTIC]) for (const mode of ['halftone', 'speedLines'] as const) {
        const colours = { 'background.colorA': '#ffdf2b', 'background.colorB': '#ff9d1c' } as const;
        await patch(page, { ...style, 'background.mode': mode, ...colours });
        await keep(page, 'print');
        for (const key of ['background.colorA', 'background.colorB'] as const) {
          await patch(page, { [key]: '#2060ff' });
          await keep(page, 'other');
          await patch(page, colours);
          expect((await compare(page, 'print', 'other')).mean, `${mode}, ${key}`).toBeGreaterThan(0.5);
        }
      }
      console.log(`F8 ${backend} change in levels: ${seen.join(', ')}`);
      await noErrors();
    });

    test('outlines stay calm in a slow turn', async ({ page }) => {
      test.setTimeout(180_000);
      const { noErrors } = await open(page, server, backend);
      await page.setViewportSize(FULL_HD);
      await page.evaluate(() => window.fluidChecks!.resolution(1920, 1080, 1));
      const most: Record<string, { most: number; jump: number }> = {};
      for (const [name, style] of [['toon', TOON], ['realistic', REALISTIC]] as const) {
        await patch(page, { ...style, 'background.mode': 'solid' });
        await show(page, 'none', 0, tierOf(backend));
        for (const step of [0.05, 0.01]) for (const net of [true, false]) {
          await page.evaluate((shown) => window.fluidChecks!.drawFabric(shown), net);
          const found = await turn(page, step);
          const key = `${name}, ${net ? 'with' : 'without'} net, ${step} degrees a frame`;
          most[key] = found;
          console.log(`F8 ${backend} ${key}: a block changes by at most ${(found.most * 100).toFixed(2)} % at ${found.at.join(', ')}, `
            + `${(found.jump * 100).toFixed(2)} % without the steady motion`);
        }
      }
      // F2 measures inside of a flat patch, where nothing but the threads moves. Here whole edges pass through the blocks, so
      // at its speed even the realistic picture changes by more. What counts there is the change that is not steady motion.
      expect.soft(most['toon, without net, 0.05 degrees a frame']!.jump, 'outlines').toBeLessThan(0.03);
      expect.soft(most['toon, without net, 0.01 degrees a frame']!.most, 'outlines, slower').toBeLessThan(0.03);
      expect.soft(most['toon, with net, 0.05 degrees a frame']!.most, 'net').toBeLessThan(most['realistic, with net, 0.05 degrees a frame']!.most);
      await noErrors();
    });
  });
}

// ---------- the app ----------

async function openApp(page: Page, more = '') {
  const errors = collectErrors(page);
  await page.goto(`${app.url}?test=1${more}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);
  return {
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    },
  };
}
const row = (page: Page, key: string) => page.locator(`[data-setting="${key}"]`);
const styleOf = (page: Page) => page.evaluate(() => window.__fluidFabric!.getSettings()['style.mode']);
/** Waits until every transition is over. Endless animations are left alone. */
const settle = (page: Page) => page.evaluate(async () => {
  const isMoving = ({ playState, effect }: Animation) => playState === 'running' && effect?.getComputedTiming().iterations !== Infinity;
  while (document.getAnimations().some(isMoving)) await new Promise(requestAnimationFrame);
});

test('a link from before this part opens in the realistic style', async ({ page }) => {
  // The link holds only what differs from the defaults, so one without the new keys is what F6 made.
  const link = await encodeLink({ ...defaultSettings(), 'fabric.color': '#224466' });
  const { noErrors } = await openApp(page, `&sim=stub${link}`);
  expect(await styleOf(page)).toBe('realistic');
  expect(await page.evaluate(() => window.__fluidFabric!.getSettings()['fabric.color'])).toBe('#224466');
  await noErrors();
});

test('the options of toon are there only while it is on, and random looks keep the style', async ({ page }) => {
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await openApp(page, '&sim=stub');
  await openSection(page, 'style');
  const options: readonly Locator[] = ['style.bands', 'style.outline', 'style.outlineColor'].map((key) => row(page, key));
  for (const option of options) await expect(option).toBeHidden();
  await row(page, 'style.mode').locator('[data-value="toon"]').click();
  expect(await styleOf(page)).toBe('toon');
  for (const option of options) await expect(option).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('d');
  await page.evaluate(() => window.__fluidFabric!.advance(1));
  expect(await styleOf(page)).toBe('toon');
  await noErrors();
});

async function openSection(page: Page, group: string): Promise<void> {
  if (!(await page.locator('.panel.open').count())) await page.locator('.toolbar .settings').click();
  const section = page.locator(`[data-group="${group}"]`);
  if ((await section.getAttribute('open')) === null) await section.locator('summary').click();
  await settle(page);
}
/** Pours for a while, so that a picture shows fluid. */
const pour = (page: Page, x = 0.47, y = 0.3, frames = 90) => page.evaluate(async ([px, py, count]) => {
  const { pointer, advance: run, setTool } = window.__fluidFabric!;
  setTool('pour');
  pointer({ phase: 'down', x: px!, y: py! });
  await run(count!);
  pointer({ phase: 'up', x: px!, y: py! });
  // Away from the object, so that the picture has no ring.
  pointer({ phase: 'hover', x: 0.01, y: 0.01 });
  await run(20);
}, [x, y, frames]);

interface Shot {
  readonly settings?: SettingsPatch;
  readonly type?: FabricType;
  /** The hand-made fluid of the page. */
  readonly fluid?: readonly ['hero' | 'string', number];
  readonly eye?: readonly [Place, Place];
}
const CLOSE: readonly [Place, Place] = [[0.75, 1.15, 1.75], [0.12, 0.36, 0]];
const SHOTS: Readonly<Record<string, Shot>> = {
  'toon-hero': { fluid: ['hero', 0] },
  'toon-ink': { fluid: ['hero', 0], eye: CLOSE },
  'toon-water': { fluid: ['hero', 1], eye: CLOSE },
  'toon-glue': { fluid: ['string', 2], eye: [[0.9, 1.1, 2.2], [-0.05, 0.55, 0]] },
  'toon-jelly': { fluid: ['hero', 3], eye: CLOSE },
  'toon-fishnet-close': { eye: [[0.12, 0.62, 1.12], [0.16, 0.2, 0.18]] },
  'toon-halftone': { settings: { 'background.mode': 'halftone', 'background.colorA': '#fff3df', 'background.colorB': '#ff6f61', 'object.color': '#ffd23c' }, fluid: ['hero', 0] },
  'toon-speedlines': { settings: { 'background.mode': 'speedLines', 'background.colorA': '#ffffff', 'background.colorB': '#20c4d8', 'object.color': '#ff7a2f' }, fluid: ['hero', 0] },
};
test('pictures of the drawn style', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await open(page, server, 'webgpu', 'high');
  await page.evaluate(() => window.fluidChecks!.resolution(1920, 1080, 1));
  for (const [name, { settings, type = 'fishnet', fluid, eye }] of Object.entries(SHOTS)) {
    await setType(page, type);
    await patch(page, { ...defaultSettings(), 'style.mode': 'toon', 'quality.tier': 'high', ...settings });
    await show(page, fluid?.[0] ?? 'none', fluid?.[1]);
    await look(page, ...(eye ?? [[1.02, 1.05, 3.05], [0, 0.03, 0]] as const));
    await advance(page, 4);
    await save(page, name);
  }
  await noErrors();
});

test('picture of a tent', async ({ page }) => {
  await page.setViewportSize(FULL_HD);
  // The hand-made fluid stops the fabric of the page from moving, so this one is the app.
  const { noErrors } = await openApp(page);
  await patch(page, { 'style.mode': 'toon', 'object.color': '#ffd23c' });
  await advance(page, 60);
  await drag(page, 'grab', [[0.6, 0.42], [0.72, 0.22]], 40, true);
  await save(page, 'toon-tent');
  await noErrors();
});

test('picture of a tear', async ({ page }) => {
  await page.setViewportSize(FULL_HD);
  // Only the stand-in fabric can tear so far.
  const { noErrors } = await open(page, server, 'webgpu');
  await page.evaluate(() => window.fluidChecks!.resolution(1920, 1080, 1));
  await setType(page, 'latex');
  await patch(page, { ...TOON, 'fabric.color': '#d8264a', 'tool.radius': 0.16 });
  await look(page, [0.2, 0.75, 1.55], [0.18, 0.25, 0.1]);
  await advance(page, 4);
  await drag(page, 'cut', [[0.3, 0.35], [0.45, 0.47], [0.62, 0.42]], 20);
  await advance(page, 40);
  await save(page, 'toon-tear');
  await noErrors();
});

test('picture of an own model with hard edges', async ({ page }) => {
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await openApp(page);
  await patch(page, { 'style.mode': 'toon', 'object.color': '#ffd23c' });
  await openSection(page, 'object');
  await row(page, 'object.kind').locator('[data-value="upload"]').click();
  await page.getByLabel('Choose a model').setInputFiles({ name: 'steps.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(glb([box(1, 1, 1)])) });
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(row(page, 'object.kind').locator('+ .file-line')).toContainText('steps.glb');
  await page.evaluate(() => window.__fluidFabric!.advance(120));
  await look(page, [2.2, 1.7, 2.4], [0, 0, 0]);
  await page.evaluate(() => window.__fluidFabric!.advance(2));
  await save(page, 'toon-hard-edges');
  await noErrors();
});

for (const { id } of PRESETS.filter(({ patch: look }) => look['style.mode'] === 'toon')) {
  test(`picture of the preset ${id}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(FULL_HD);
    const { noErrors } = await openApp(page);
    await page.getByRole('button', { name: 'Looks', exact: true }).click();
    await page.locator(`[data-look="${id}"]`).click();
    // The object loads, and then the fabric settles on it.
    await expect(page.locator('#notice:visible', { hasText: 'Preparing' })).toHaveCount(0);
    await page.evaluate(() => window.__fluidFabric!.advance(120));
    await pour(page);
    await save(page, `toon-preset-${id}`);
    await noErrors();
  });
}

test('picture of the panel', async ({ page }) => {
  await page.setViewportSize(FULL_HD);
  const { noErrors } = await openApp(page, '&sim=stub');
  await page.getByRole('button', { name: 'Looks', exact: true }).click();
  await page.locator('[data-look="sunday-comic"]').click();
  await expect(page.locator('.looks-panel')).not.toHaveAttribute('data-painting');
  for (const group of ['background', 'style']) await openSection(page, group);
  await row(page, 'style.outlineColor').scrollIntoViewIfNeeded();
  await pour(page);
  await settle(page);
  await save(page, 'toon-panel', `,${(await page.screenshot()).toString('base64')}`);
  await noErrors();
});
