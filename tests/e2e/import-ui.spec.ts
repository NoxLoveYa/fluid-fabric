// The import window: a model of the user from the file to the scene. The models are made here.

import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { box, glb } from '../unit/s1/testFiles';

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

const ready = async (page: Page) => {
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);
  await expect(page.locator('#loading')).toHaveCount(0);
};
/** `held` keeps a file on its way to the worker, and `objects` notes the size and the sleeve of what the scene is given. */
async function open(page: Page, more = '&sim=stub') {
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    const { postMessage } = Worker.prototype;
    Object.assign(window, { hold: false, objects: [] });
    Worker.prototype.postMessage = function (this: Worker, ...args: Parameters<Worker['postMessage']>) {
      if (!((window as never as { hold: boolean }).hold && args[0] instanceof File)) postMessage.apply(this, args);
    } as Worker['postMessage'];
  });
  await page.goto(`${server.url}?test=1${more}`);
  await ready(page);
  await watchObjects(page);
  return async () => expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
}
const watchObjects = (page: Page) => page.evaluate(() => {
  const { simulation } = window.__fluidFabric!;
  const load = simulation.loadObject.bind(simulation);
  simulation.loadObject = (object) => {
    const size = [0, 1, 2].map((k) => Math.max(...object.positions.filter((_, i) => i % 3 === k)));
    const { topology } = object;
    (window as never as { objects: unknown[] }).objects.push([
      size.indexOf(Math.max(...size)), topology.kind === 'sleeve' ? topology.axis : topology.kind,
    ]);
    return load(object);
  };
});
/** For each object that reached the scene: its longest side (0 is x), and the way of its sleeve. */
const objects = (page: Page) => page.evaluate(() => (window as never as { objects: unknown[] }).objects);

/** A plank that lies on its side: long in x, flat in z. */
const PLANK = { name: 'plank.glb', mimeType: '', buffer: Buffer.from(glb([box(3, 1, 0.5)])) };
const POLE = { name: 'pole.glb', mimeType: '', buffer: Buffer.from(glb([box(0.5, 0.5, 3)])) };
const BROKEN = { name: 'broken.glb', mimeType: '', buffer: Buffer.from('not a model') };

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Import a model' });
const input = (page: Page) => page.getByLabel('Choose a model');
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const kind = (page: Page) => page.evaluate(() => window.__fluidFabric!.getSettings()['object.kind']);
const line = (page: Page) => page.locator('[data-setting="object.kind"] + .file-line');
async function openObject(page: Page): Promise<void> {
  if (!(await page.locator('.panel.open').count())) await page.locator('.toolbar .settings').click();
  const section = page.locator('[data-group="object"]');
  if ((await section.getAttribute('open')) === null) await section.locator('summary').click();
}
async function openWindow(page: Page): Promise<void> {
  await openObject(page);
  await page.getByRole('button', { name: 'Import a model' }).click();
  await expect(dialog(page)).toBeVisible();
}
const isReady = (page: Page) => expect(dialog(page).locator('.importer-stage.drawn canvas')).toBeVisible();
async function bring(page: Page): Promise<void> {
  await button(page, 'Import').click();
  await expect(dialog(page)).toHaveCount(0);
}

test('a chosen model is turned, gets its direction, and comes back after a reload', async ({ page }) => {
  const noErrors = await open(page);
  await openObject(page);
  await page.locator('[data-setting="object.kind"] [data-value="upload"]').click();
  await expect(button(page, 'Choose a file')).toBeFocused();
  expect(await kind(page)).toBe('knot');
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Choose a file').click();
  await (await chooser).setFiles(PLANK);
  await isReady(page);
  await expect(dialog(page)).toContainText('12 triangles');
  await expect(dialog(page)).toContainText('from side to side, along the longest side');

  await button(page, 'Roll').click();
  await expect(dialog(page)).toContainText('from bottom to top');
  await button(page, 'Reset').click();
  await expect(dialog(page)).toContainText('from side to side');
  await button(page, 'Roll').click();
  await dialog(page).getByRole('radio', { name: 'Front to back' }).click();
  expect(await objects(page)).toEqual([]);
  await bring(page);
  expect(await kind(page)).toBe('upload');
  expect(await objects(page)).toEqual([[1, 'z']]);
  await expect(line(page)).toContainText('plank.glb');

  // The same file with another placement is built again.
  await line(page).getByRole('button', { name: /^Edit/ }).click();
  await isReady(page);
  await expect(dialog(page)).toContainText('plank.glb');
  await expect(dialog(page).getByRole('radio', { name: 'Front to back' })).toBeChecked();
  await dialog(page).getByRole('radio', { name: 'Sideways' }).click();
  await bring(page);
  expect(await objects(page)).toEqual([[1, 'z'], [1, 'x']]);

  await page.reload();
  await ready(page);
  await watchObjects(page);
  await openObject(page);
  await page.locator('[data-setting="object.kind"] [data-value="upload"]').click();
  await expect.poll(() => objects(page)).toEqual([[1, 'x']]);
  await expect(dialog(page)).toHaveCount(0);

  await line(page).getByRole('button', { name: /^Replace/ }).click();
  await input(page).setInputFiles(POLE);
  await isReady(page);
  await bring(page);
  await expect(line(page)).toContainText('pole.glb');
  expect((await objects(page)).at(-1)).toEqual([2, 'z']);
  await noErrors();
});

test('a dropped model opens the window, and one more takes its place', async ({ page }) => {
  const noErrors = await open(page);
  const drag = (type: string, { name, buffer }: typeof PLANK) => page.evaluate(([event, title, data]) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data!), (char) => char.charCodeAt(0))], title!));
    document.elementFromPoint(300, 300)!.dispatchEvent(new DragEvent(event!, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, [type, name, buffer.toString('base64')] as const);
  await drag('dragenter', PLANK);
  await expect(page.locator('.drop-zone:visible')).toHaveCount(1);
  await drag('drop', PLANK);
  await isReady(page);
  await expect(page.locator('.drop-zones')).toBeHidden();
  await expect(dialog(page)).toContainText('plank.glb');
  await drag('dragenter', POLE);
  await expect(dialog(page)).toHaveClass(/over/);
  await expect(page.locator('.drop-zones')).toBeHidden();
  await drag('drop', POLE);
  await expect(dialog(page)).not.toHaveClass(/over/);
  await expect(dialog(page)).toContainText('pole.glb');
  await isReady(page);
  await bring(page);
  expect(await objects(page)).toEqual([[2, 'z']]);
  await noErrors();
});

test('works with the keyboard alone, and keeps the keys to itself', async ({ page }) => {
  const noErrors = await open(page);
  await openObject(page);
  const opener = page.getByRole('button', { name: 'Import a model' });
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Choose a file')).toBeFocused();
  const settings = await page.evaluate(() => ({ ...window.__fluidFabric!.getSettings() }));
  for (const key of ['d', 'h', 'q', '2']) await page.keyboard.press(key);
  expect(await page.evaluate(() => ({ ...window.__fluidFabric!.getSettings() }))).toEqual(settings);
  await expect(page.locator('#interface')).not.toHaveClass(/hidden/);
  const isInside = () => page.evaluate(() => document.activeElement!.closest('[role="dialog"]') !== null);
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await isInside()).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener).toBeFocused();

  await page.keyboard.press('Enter');
  const chooser = page.waitForEvent('filechooser');
  await expect(button(page, 'Choose a file')).toBeFocused();
  await page.keyboard.press('Enter');
  await (await chooser).setFiles(PLANK);
  await isReady(page);
  await expect(page.locator('#spoken')).toHaveText('plank.glb is ready. 12 triangles');
  await expect(button(page, 'Import')).toBeFocused();
  // Around from the last control to the first, the preview, and on to the turns.
  const stops: string[] = [];
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press('Tab');
    stops.push(await page.evaluate(() => document.activeElement!.getAttribute('aria-label') ?? document.activeElement!.textContent!));
    if (stops.at(-1) === 'Roll') await page.keyboard.press('Space');
    if (stops.at(-1) === 'Automatic') await page.keyboard.press('ArrowRight');
  }
  expect(stops).toEqual(['Close', 'Preview of the model. Arrow keys turn the view', 'Replace', 'Tip forward', 'Turn', 'Roll', 'Automatic', 'Cancel', 'Import']);
  await expect(dialog(page).getByRole('radio', { name: 'Upright' })).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  expect(await objects(page)).toEqual([[1, 'y']]);
  // The button that opened the window has made room for the line with the file.
  await expect(page.locator('#scene')).toBeFocused();
  await noErrors();
});

test('reading can be stopped, and a late answer changes nothing', async ({ page }) => {
  const noErrors = await open(page);
  await openWindow(page);
  await page.evaluate(() => Object.assign(window, { hold: true }));
  await input(page).setInputFiles(PLANK);
  await expect(dialog(page)).toContainText('Reading plank.glb');
  await expect(button(page, 'Import')).toBeHidden();
  await button(page, 'Stop').click();
  await expect(button(page, 'Choose a file')).toBeFocused();
  await page.evaluate(() => Object.assign(window, { hold: false }));
  await input(page).setInputFiles(POLE);
  await isReady(page);
  // Stopping the next one brings back the model that was there.
  await page.evaluate(() => Object.assign(window, { hold: true }));
  await input(page).setInputFiles(PLANK);
  await button(page, 'Stop').click();
  await expect(dialog(page)).toContainText('pole.glb');
  await isReady(page);
  await button(page, 'Cancel').click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await kind(page)).toBe('knot');
  expect(await objects(page)).toEqual([]);
  await noErrors();
});

test('a file that cannot be read says so in the window, and so does a fabric that does not fit', async ({ page }) => {
  await open(page);
  await openWindow(page);
  for (const [file, text] of [
    [BROKEN, 'one GLB file with everything inside'],
    [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }, 'Use GLB, GLTF, OBJ, STL, PLY or FBX'],
    [{ name: 'nothing.stl', mimeType: '', buffer: Buffer.alloc(0) }, 'This file is empty'],
  ] as const) {
    await input(page).setInputFiles(file);
    await expect(dialog(page), file.name).toContainText(text);
    await expect(button(page, 'Choose another file')).toBeFocused();
    await expect(page.locator('#spoken')).toContainText(text);
  }
  await expect(page.locator('#notice')).toBeHidden();

  await page.evaluate(() => {
    const { simulation } = window.__fluidFabric!;
    const load = simulation.loadObject;
    simulation.loadObject = async () => {
      simulation.loadObject = load;
      throw new Error('The fabric found no way around it.');
    };
  });
  await input(page).setInputFiles(PLANK);
  await button(page, 'Tip forward').click();
  await button(page, 'Import').click();
  await expect(dialog(page)).toContainText('The fabric found no way around it.');
  expect(await kind(page)).toBe('knot');
  // The way back keeps the placement.
  await button(page, 'Back to plank.glb').click();
  await expect(button(page, 'Reset')).toBeEnabled();
  await bring(page);
  expect(await kind(page)).toBe('upload');
});

test('a model that an older version kept comes back as it is in the file', async ({ page }) => {
  const noErrors = await open(page);
  await page.evaluate(async (data) => {
    const opening = indexedDB.open('fluid-fabric', 1);
    await new Promise((resolve) => (opening.onsuccess = resolve));
    const transaction = opening.result.transaction('assets', 'readwrite');
    transaction.objectStore('assets').put(new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], 'plank.glb'), 'objectModel');
    await new Promise((resolve) => (transaction.oncomplete = resolve));
  }, PLANK.buffer.toString('base64'));
  await page.reload();
  await ready(page);
  await watchObjects(page);
  await openObject(page);
  await page.locator('[data-setting="object.kind"] [data-value="upload"]').click();
  await expect.poll(() => objects(page)).toEqual([[0, 'x']]);
  await line(page).getByRole('button', { name: /^Edit/ }).click();
  await isReady(page);
  await expect(dialog(page).getByRole('radio', { name: 'Automatic' })).toBeChecked();
  await noErrors();
});

test('the preview turns slowly by itself, and stands still with reduced motion', async ({ page }) => {
  await open(page);
  const show = async () => {
    await openWindow(page);
    await input(page).setInputFiles(PLANK);
    await isReady(page);
  };
  /** How many draw calls the preview makes in a second. */
  const draws = () => page.evaluate(async () => {
    const gl = document.querySelector<HTMLCanvasElement>('.importer-stage canvas')!.getContext('webgl2')!;
    const { drawElements } = gl;
    let count = 0;
    gl.drawElements = (...args) => (count++, drawElements.apply(gl, args));
    const start = performance.now();
    while (performance.now() - start < 1000) await new Promise(requestAnimationFrame);
    gl.drawElements = drawElements;
    return count;
  });
  await show();
  // Longer than everything that moves when the model comes.
  await expect.poll(async () => (await draws()) > 20 && (await draws()) > 20 && (await draws()) > 20).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await show();
  await expect.poll(draws).toBe(0);
  // Longer than the rest before the turning.
  for (let i = 0; i < 3; i++) expect(await draws()).toBe(0);
});

test('opened and closed 20 times, it leaves nothing behind', async ({ page }) => {
  await page.addInitScript(() => {
    const { getContext } = HTMLCanvasElement.prototype;
    const contexts: WeakRef<WebGL2RenderingContext>[] = [];
    Object.assign(window, { contexts });
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: [string]) {
      const context = getContext.apply(this, args as never) as unknown;
      if (context instanceof WebGL2RenderingContext && !contexts.some((one) => one.deref() === context)) contexts.push(new WeakRef(context));
      return context;
    } as never;
  });
  const noErrors = await open(page);
  await openWindow(page);
  await input(page).setInputFiles(PLANK);
  await isReady(page);
  await bring(page);
  const client = await page.context().newCDPSession(page);
  const measure = async () => {
    await client.send('HeapProfiler.collectGarbage');
    const { nodes } = await client.send('Memory.getDOMCounters');
    const { usedSize } = await client.send('Runtime.getHeapUsage');
    const live = await page.evaluate(() => (window as never as { contexts: WeakRef<WebGL2RenderingContext>[] }).contexts
      .filter((one) => one.deref()?.isContextLost() === false).length);
    return { nodes, usedSize, live };
  };
  const round = async () => {
    await line(page).getByRole('button', { name: /^Edit/ }).click();
    await isReady(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
  };
  for (let i = 0; i < 3; i++) await round();
  const before = await measure();
  for (let i = 0; i < 20; i++) await round();
  const after = await measure();
  // Not left to the garbage collector: a browser has only a few contexts, and the scene can be on one of them.
  expect(after.live).toBe(0);
  expect(after.nodes - before.nodes).toBeLessThan(400);
  expect(after.usedSize - before.usedSize).toBeLessThan(4e6);
  await noErrors();
});

for (const backend of ['webgpu', 'webgl2']) {
  test(`a model goes into the real scene on ${backend}, and the window fits a narrow screen`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 360, height: 640 });
    const noErrors = await open(page, `&backend=${backend}`);
    await openWindow(page);
    await input(page).setInputFiles(PLANK);
    await isReady(page);
    // Nothing is wider than the screen, and nothing is too small for a finger.
    const small = await dialog(page).evaluate((element) => [...element.querySelectorAll('button')].filter((one) => one.checkVisibility())
      .map((one) => ({ name: one.textContent, box: one.getBoundingClientRect() }))
      .filter(({ box: { width, height, left, right } }) => width < 24 || height < 24 || left < 0 || right > innerWidth).map(({ name }) => name));
    expect(small).toEqual([]);
    await button(page, 'Roll').click();
    await bring(page);
    await page.evaluate(() => window.__fluidFabric!.advance(5));
    expect(await objects(page)).toEqual([[1, 'y']]);
    await noErrors();
  });
}
