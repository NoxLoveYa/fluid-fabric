// What happens when things go wrong or come at a bad moment: failed starts, the stopped screen, undo, keys and screens.
// Most tests use the stand-in simulation. The whole file runs under a sub-folder, as a hosted app can.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { FrameInput } from '../../src/contracts/simulation';
import type { Settings } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/fix-app/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer('/sub/');
});
test.afterAll(async () => {
  await server?.close();
});

async function open(page: Page, more = '') {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&sim=stub${more}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);
  return {
    errors,
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    },
  };
}
const advance = (page: Page, frames = 1) => page.evaluate((n) => window.__fluidFabric!.advance(n), frames);
const settingsOf = (page: Page) => page.evaluate(() => ({ ...window.__fluidFabric!.getSettings() })) as Promise<Settings>;
const patch = (page: Page, values: Partial<Settings>) => page.evaluate((v) => window.__fluidFabric!.patchSettings(v), values);
const loseContext = (page: Page) => page.evaluate(() => void document.querySelector('canvas')!.dispatchEvent(new Event('webglcontextlost')));

/** Two pictures side by side, in one file. */
async function beside(page: Page, name: string, left: Buffer, right: Buffer): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  const data = await page.evaluate(async (images) => {
    const [a, b] = await Promise.all(images.map(async (image) => createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob())));
    const canvas = document.createElement('canvas');
    Object.assign(canvas, { width: a!.width + b!.width + 8, height: Math.max(a!.height, b!.height) });
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#e0007a';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(a!, 0, 0);
    context.drawImage(b!, a!.width + 8, 0);
    return canvas.toDataURL('image/png').split(',')[1]!;
  }, [left.toString('base64'), right.toString('base64')]);
  await writeFile(`${SHOTS}${name}.png`, Buffer.from(data, 'base64'));
}

test('runs from a sub-folder, with its worker, font and pictures', async ({ page }) => {
  const failed: string[] = [];
  page.on('requestfailed', (request) => failed.push(request.url()));
  page.on('response', (response) => response.status() >= 400 && failed.push(response.url()));
  const errors = collectErrors(page);
  await page.goto(`${server.url}?backend=webgl2`);
  await expect(page.locator('html[data-ready]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Looks', exact: true }).click();
  const pictures = page.locator('img.look-picture');
  await expect.poll(() => pictures.first().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  expect(await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].map(({ status }) => status);
  })).toEqual(['loaded']);
  expect(failed).toEqual([]);
  expect(errors.filter((message) => !message.includes('WebGL'))).toEqual([]);
});

test('uses WebGL2 when the browser refuses the WebGPU device', async ({ page }) => {
  await page.addInitScript(() => {
    GPUAdapter.prototype.requestDevice = () => Promise.reject(new Error('refused'));
  });
  await open(page);
  expect(await page.evaluate(() => window.__fluidFabric!.backend)).toBe('webgl2');
});

test('a simulation that does not load gives a screen with both ways on', async ({ page }) => {
  await page.route('**/assets/stub-*.js', (route) => route.abort());
  await page.goto(`${server.url}?sim=stub`);
  const screen = page.getByRole('alertdialog');
  await expect(screen).toContainText('did not start');
  await expect(screen.getByRole('button')).toHaveText(['Try again', 'Start at low quality']);
  await expect(page.getByRole('link')).toHaveCount(0);
  await page.unroute('**/assets/stub-*.js');
  await screen.getByRole('button', { name: 'Start at low quality' }).click();
  await expect(page).toHaveURL(/tier=low/);
  await expect(page.locator('html[data-ready]')).toHaveCount(1);
  await expect(screen).toHaveCount(0);
});

/** The stand-in, which runs out of graphics memory while `__full` is set. */
const fillableMemory = (page: Page) => page.route('**/assets/stub-*.js', (route) => route.fulfill({
  contentType: 'text/javascript',
  body: `export const createStubSimulation = async (options) => {
    if (globalThis.__full) throw Object.assign(new Error('no room'), { code: 'out-of-memory' });
    return (await import(import.meta.url + '?real')).createStubSimulation(options);
  };`,
}));

test('shows the out-of-memory screen at the start and after a restart', async ({ page }) => {
  await fillableMemory(page);
  await page.addInitScript(() => Object.assign(window, { __full: location.search.includes('full') }));
  await page.goto(`${server.url}?sim=stub&full`);
  const screen = page.getByRole('alertdialog');
  await expect(screen).toContainText('memory is full');
  await expect(screen.getByRole('button')).toHaveText(['Start at low quality', 'Try again']);
  await page.waitForFunction(() => document.querySelector('#loading') === null);
  const atStart = await page.screenshot();

  await open(page);
  await loseContext(page);
  await expect(screen).toContainText('Lost contact');
  await page.evaluate(() => Object.assign(window, { __full: true }));
  await screen.getByRole('button', { name: 'Start again' }).click();
  await expect(screen).toHaveCount(1);
  await expect(screen).toContainText('memory is full');
  await expect(page.locator('#interface')).toHaveAttribute('inert', '');
  await expect(screen.getByRole('button').first()).toBeFocused();
  await beside(page, 'start-screens', atStart, await page.screenshot());
  await page.evaluate(() => Object.assign(window, { __full: false }));
  await screen.getByRole('button', { name: 'Start at low quality' }).click();
  await expect(screen).toHaveCount(0);
  await expect(page.locator('#interface')).not.toHaveAttribute('inert');
  expect((await settingsOf(page))['quality.tier']).toBe('low');
});

test('offers Undo after a random look, a preset and a link', async ({ page }) => {
  const { noErrors } = await open(page);
  await patch(page, { 'fabric.color': '#123456' });
  const mine = await settingsOf(page);
  const undo = page.locator('#notice').getByRole('button', { name: 'Undo' });
  await page.keyboard.press('d');
  await expect(undo).toBeVisible();
  await expect(page.locator('#spoken')).toHaveText('A new random look');
  await advance(page, 3);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}undo-look.png` });
  expect(await settingsOf(page)).not.toEqual(mine);
  await undo.click();
  expect(await settingsOf(page)).toEqual(mine);

  await page.getByRole('button', { name: 'Looks', exact: true }).click();
  await page.locator('[data-look]').nth(1).click();
  await undo.click();
  expect(await settingsOf(page)).toEqual(mine);

  await page.evaluate(() => (location.hash = '#s=1.broken'));
  await expect(page.locator('#notice')).toContainText('This link is damaged, so nothing was changed.');
  expect(await settingsOf(page)).toEqual(mine);
  await noErrors();
});

test('keeps the settings of a fabric when its button is clicked again', async ({ page }) => {
  const { noErrors } = await open(page);
  await page.locator('.toolbar .settings').and(page.locator('[aria-expanded="false"]')).click({ timeout: 1000 }).catch(() => {});
  await page.locator('[data-group="fabric"] summary').click();
  const fishnet = page.locator('[data-setting="fabric.type"] [data-value="fishnet"]');
  await fishnet.click();
  await patch(page, { 'fabric.netSize': 0.15 });
  await fishnet.click();
  expect((await settingsOf(page))['fabric.netSize']).toBe(0.15);
  await noErrors();
});

test('the hue slider stays at its right end, and a reset by keyboard keeps the focus', async ({ page }) => {
  const { noErrors } = await open(page);
  await page.locator('.toolbar .settings').and(page.locator('[aria-expanded="false"]')).click({ timeout: 1000 }).catch(() => {});
  await page.locator('[data-group="fabric"] summary').click();
  const colour = page.locator('[data-setting="fabric.color"]');
  await patch(page, { 'fabric.color': '#cc3333' });
  await colour.locator('.colour-swatch').click();
  await colour.locator('.hue').focus();
  await page.keyboard.press('End');
  await expect(colour.locator('.hue')).toHaveValue('359');

  const size = page.locator('[data-setting="fabric.netSize"]');
  await patch(page, { 'fabric.netSize': 0.15 });
  await size.locator('.row-reset').focus();
  await page.keyboard.press('Enter');
  await expect(size.locator('input[type="range"]')).toBeFocused();
  await noErrors();
});

test('takes no key and no file while it is stopped', async ({ page }) => {
  await open(page);
  await loseContext(page);
  await expect(page.getByRole('alertdialog')).toBeVisible();
  const before = await settingsOf(page);
  for (const key of ['d', 'v', 'h', 'q', 'w', 's']) await page.keyboard.press(key);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['not a picture'], 'a.png', { type: 'image/png' }));
    for (const type of ['dragenter', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  expect(await settingsOf(page)).toEqual(before);
  await expect(page.locator('#interface')).not.toHaveClass(/hidden/);
  await expect(page.locator('.library.recording')).toHaveCount(0);
  await expect(page.locator('#notice')).toBeHidden();
  await expect(page.locator('.drop-zones')).toBeHidden();
});

test('leaves a hidden interface out of reach when the stopped screen closes', async ({ page }) => {
  await open(page);
  await page.keyboard.press('h');
  await loseContext(page);
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.locator('#interface')).toHaveAttribute('inert', '');
});

test('pours with Enter held on the scene', async ({ page }) => {
  const { noErrors } = await open(page);
  await page.evaluate(() => {
    const { simulation } = window.__fluidFabric!;
    const phases: string[] = [];
    const step = simulation.step.bind(simulation);
    simulation.step = (input: FrameInput) => {
      phases.push(...input.pointers.map(({ phase, tool }) => `${phase} ${tool}`));
      step(input);
    };
    Object.assign(window, { phases });
  });
  await page.locator('#scene').focus();
  await page.keyboard.down('Enter');
  await advance(page);
  await page.keyboard.down('Enter');
  await advance(page);
  await page.keyboard.up('Enter');
  await advance(page);
  expect(await page.evaluate(() => (window as unknown as { phases: string[] }).phases)).toEqual(['down pour', 'move pour', 'up pour']);
  await noErrors();
});

test('keeps the toolbar under the looks when the phone changes its height', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const { noErrors } = await open(page);
  await page.getByRole('button', { name: 'Looks', exact: true }).tap();
  await expect(page.locator('.toolbar')).toHaveAttribute('inert', '');
  await page.setViewportSize({ width: 390, height: 700 });
  // Two frames: the resize event, and whoever watches sizes.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(page.locator('.toolbar')).toHaveAttribute('inert', '');
  await noErrors();
  await context.close();
});

test('removes the loading screen also with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await expect(page.locator('#loading')).toHaveCount(0);
});

test('says so when a look cannot be restored or deleted, and saves without randomUUID', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Crypto.prototype, 'randomUUID', { value: undefined }));
  const { noErrors } = await open(page);
  await page.getByRole('button', { name: 'Looks', exact: true }).click();
  await page.getByRole('button', { name: 'Save look' }).click();
  const remove = page.getByRole('button', { name: 'Delete Look 1' });
  await expect(remove).toBeVisible();
  const block = (blocked: boolean) => page.evaluate((on) => {
    const own = window as unknown as { setItem?: Storage['setItem'] };
    own.setItem ??= Storage.prototype.setItem;
    Storage.prototype.setItem = on ? () => { throw new DOMException('blocked', 'SecurityError'); } : own.setItem;
  }, blocked);
  await block(true);
  await remove.click();
  await expect(page.locator('#notice')).toContainText('the look was not deleted');
  await block(false);
  await remove.click();
  await block(true);
  await page.locator('#notice').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#notice')).toContainText('the look was not saved');
  await noErrors();
});

test('shows the scene again after a frame without a size', async ({ page }) => {
  await page.route(`${server.url}host.html`, (route) => route.fulfill({
    contentType: 'text/html', body: '<iframe src="./?test=1&sim=stub" style="width:800px;height:600px;border:0"></iframe>',
  }));
  const errors = collectErrors(page);
  await page.goto(`${server.url}host.html`);
  const frame = page.frames()[1]!;
  await frame.waitForFunction(() => window.__fluidFabric !== undefined);
  await frame.evaluate(() => window.__fluidFabric!.ready);
  const picture = () => frame.evaluate(() => window.__fluidFabric!.capture());
  const before = await picture();
  const resize = async (width: number, height: number) => {
    await page.locator('iframe').evaluate((element, [w, h]) => Object.assign((element as HTMLElement).style, { width: `${w}px`, height: `${h}px` }), [width, height] as const);
    await frame.waitForFunction((w) => innerWidth === w, width);
    await frame.evaluate(() => new Promise((done) => setTimeout(done)));
  };
  await resize(0, 0);
  await resize(800, 600);
  await frame.evaluate(() => window.__fluidFabric!.advance(2));
  const after = await picture();
  const differing = await page.evaluate(async (images) => {
    const [a, b] = await Promise.all(images.map(async (image) => {
      const bitmap = await createImageBitmap(await (await fetch(image)).blob());
      const context = new OffscreenCanvas(800, 600).getContext('2d')!;
      context.drawImage(bitmap, 0, 0, 800, 600);
      return context.getImageData(0, 0, 800, 600).data;
    }));
    let count = 0;
    for (let i = 0; i < a!.length; i += 4) if (Math.abs(a![i]! - b![i]!) + Math.abs(a![i + 1]! - b![i + 1]!) > 40) count++;
    return count / (800 * 600);
  }, [before, after]);
  expect(differing).toBeLessThan(0.02);
  expect(errors).toEqual([]);
});

test('opens when the storage never answers', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => ({}) as IDBOpenDBRequest;
  });
  const { noErrors } = await open(page);
  await expect(page.locator('#loading')).toHaveCount(0);
  await noErrors();
});

test('colours the title by what is behind it', async ({ page }) => {
  const { PRESETS } = await import('../../src/app/presets');
  const { noErrors } = await open(page);
  await patch(page, PRESETS.find(({ name }) => name === 'Rain on Chrome')!.patch);
  await advance(page, 3);
  const title = page.locator('.corner h1');
  const settle = () => page.evaluate(() => Promise.allSettled(document.getAnimations()
    .filter(({ effect }) => effect?.getComputedTiming().iterations !== Infinity).map(({ finished }) => finished)));
  await settle();
  const after = await page.screenshot({ clip: { x: 0, y: 0, width: 640, height: 200 } });
  // Without its own colour the title has that of the interface, as it had before.
  const own = await title.evaluate((element) => {
    const colour = element.style.color;
    element.style.color = '';
    return colour;
  });
  expect(own).not.toBe('');
  await settle();
  const before = await page.screenshot({ clip: { x: 0, y: 0, width: 640, height: 200 } });
  await beside(page, 'title', before, after);
  await noErrors();
});
