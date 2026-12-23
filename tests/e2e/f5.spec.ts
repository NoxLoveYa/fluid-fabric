// Tools, panel and input with real mouse, touch and keyboard events. The hook only advances frames and reads.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { FLUID_IDS, SETTINGS_SCHEMA, type SettingDef, type SettingKey, type Settings } from '../../src/contracts/settings';
import type { FrameInput, PointerSample } from '../../src/contracts/simulation';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/f5/', import.meta.url));
const PHONE = { width: 390, height: 844 };
const FULL_HD = { width: 1920, height: 1080 };
/** On the knot, clear of the interface, at 1280 x 720. */
const ON_KNOT = { x: 560, y: 300 };
const SCHEMA = Object.entries(SETTINGS_SCHEMA) as [SettingKey, SettingDef][];

interface Recorded {
  readonly frames: readonly PointerSample[][];
  /** The keys of every applySettings call, with the frame that it came before. */
  readonly applied: readonly { readonly frame: number; readonly keys: string[] }[];
}

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

async function open(page: Page, more = '') {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&sim=stub${more}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  const adapter = await page.evaluate(async () => {
    await window.__fluidFabric!.ready;
    return { backend: window.__fluidFabric!.backend, ...window.__fluidFabric!.adapter };
  });
  if (adapter.backend === 'webgpu') expect(adapter.isFallback, 'software adapter').toBe(false);
  await page.evaluate(() => {
    const { simulation } = window.__fluidFabric!;
    const recorded = { frames: [] as unknown[], applied: [] as unknown[] };
    const step = simulation.step.bind(simulation);
    const apply = simulation.applySettings.bind(simulation);
    simulation.step = (input: FrameInput) => {
      recorded.frames.push(input.pointers);
      step(input);
    };
    simulation.applySettings = (settings, changed) => {
      recorded.applied.push({ frame: recorded.frames.length, keys: [...changed] });
      apply(settings, changed);
    };
    Object.assign(window, { recorded });
  });
  return {
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    },
  };
}

const advance = (page: Page, frames = 1) => page.evaluate((n) => window.__fluidFabric!.advance(n), frames);
const settingsOf = (page: Page) => page.evaluate(() => ({ ...window.__fluidFabric!.getSettings() })) as Promise<Settings>;
const valueOf = async (page: Page, key: SettingKey) => (await settingsOf(page))[key];
/** What the simulation received since the last call. */
const take = (page: Page) => page.evaluate(() => {
  const { recorded } = window as unknown as { recorded: { frames: unknown[]; applied: unknown[] } };
  return { frames: recorded.frames.splice(0), applied: recorded.applied.splice(0) };
}) as unknown as Promise<Recorded>;
const phases = ({ frames }: Recorded) => frames.map((samples) => samples.map(({ phase, tool }) => `${phase} ${tool}`).join(', '));
const section = (page: Page, group: string) => page.locator(`[data-group="${group}"]`);
const row = (page: Page, key: SettingKey) => page.locator(`[data-setting="${key}"]`);
async function openSection(page: Page, group: string): Promise<void> {
  if (!(await page.locator('.panel.open').count())) await page.locator('.toolbar .settings').click();
  if ((await section(page, group).getAttribute('open')) === null) await section(page, group).locator('summary').click();
  await settle(page);
}
/** Waits until every transition is over. Endless animations are left alone. */
const settle = (page: Page) => page.evaluate(async () => {
  const running = document.getAnimations().filter(({ effect }) => effect?.getComputedTiming().iterations !== Infinity);
  await Promise.allSettled(running.map(({ finished }) => finished));
});

/** Real touches, which Playwright has no call for. */
async function touchscreen(page: Page) {
  const client = await page.context().newCDPSession(page);
  return (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: [x: number, y: number][]) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
}

// ---------- tools ----------

test('each tool sends down, one move per frame while held, and up', async ({ page }) => {
  const { noErrors } = await open(page);
  for (const [i, tool] of ['pour', 'grab', 'poke', 'cut', 'blow', 'wipe'].entries()) {
    // Odd ones with the key, even ones with the button.
    if (i % 2 === 0) await page.keyboard.press(`${i + 1}`);
    else await page.locator(`.tools [data-value="${tool}"]`).click();
    await page.mouse.move(ON_KNOT.x, ON_KNOT.y);
    await advance(page);
    await take(page);
    await page.mouse.down();
    await advance(page, 3);
    for (let step = 1; step <= 5; step++) await page.mouse.move(ON_KNOT.x + step * 4, ON_KNOT.y);
    await advance(page, 2);
    await page.mouse.up();
    await advance(page, 2);
    const recorded = await take(page);
    const move = `move ${tool}`;
    expect(phases(recorded), tool).toEqual([`down ${tool}`, move, move, move, move, `up ${tool}`, '']);
    const [first, , , moved] = recorded.frames.map(([sample]) => sample);
    expect(moved!.direction[0], tool).toBeGreaterThan(first!.direction[0]);
  }
  await noErrors();
});

test('lets go when the window loses the focus', async ({ page }) => {
  const { noErrors } = await open(page);
  await page.keyboard.press('2');
  await page.mouse.move(ON_KNOT.x, ON_KNOT.y);
  await advance(page);
  await page.mouse.down();
  await advance(page, 2);
  await take(page);
  // Playwright keeps every page focused, but the focus can go to another window inside the page.
  expect(await page.evaluate(() => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    let trusted = false;
    addEventListener('blur', (event) => (trusted = event.isTrusted), { once: true });
    frame.contentWindow!.focus();
    return trusted;
  })).toBe(true);
  await page.mouse.move(ON_KNOT.x + 20, ON_KNOT.y);
  await advance(page, 2);
  const all = phases(await take(page));
  expect(all[0]).toContain('cancel grab');
  expect(all.join()).not.toContain('move');
  await page.mouse.up();
  await noErrors();
});

test('orbit, right button, wheel and tilt stay out of the simulation', async ({ page }) => {
  const { noErrors } = await open(page);
  /** Where the camera is, read from the ray of a hovering mouse. */
  const eye = async () => {
    await page.mouse.move(ON_KNOT.x, ON_KNOT.y);
    await page.keyboard.press('1');
    await page.mouse.move(ON_KNOT.x + 1, ON_KNOT.y);
    await advance(page);
    return (await take(page)).frames.flat().at(-1)!.origin;
  };
  const drag = async (button: 'left' | 'right') => {
    await take(page);
    await page.mouse.move(ON_KNOT.x, ON_KNOT.y);
    await page.mouse.down({ button });
    await page.mouse.move(ON_KNOT.x + 120, ON_KNOT.y + 40, { steps: 4 });
    await advance(page, 2);
    await page.mouse.up({ button });
    await advance(page, 40);
    expect(phases(await take(page)).join().replace(/hover \w+|[, ]/g, '')).toBe('');
  };
  const start = await eye();
  await drag('right');
  const turned = await eye();
  expect(turned[0]).toBeLessThan(start[0] - 0.3);
  await page.keyboard.press('8');
  await drag('left');
  const further = await eye();
  expect(further[0]).toBeLessThan(turned[0] - 0.3);
  expect(Math.hypot(...further)).toBeCloseTo(Math.hypot(...start), 3);

  await page.mouse.wheel(0, 300);
  await advance(page, 40);
  expect(Math.hypot(...await eye())).toBeGreaterThan(Math.hypot(...start) * 1.2);

  await page.keyboard.press('7');
  await drag('left');
  const settings = await settingsOf(page);
  expect(Math.abs(settings['world.tiltX']) + Math.abs(settings['world.tiltZ'])).toBeGreaterThan(5);
  await page.getByRole('button', { name: 'Level' }).click();
  expect(await settingsOf(page)).toMatchObject({ 'world.tiltX': 0, 'world.tiltZ': 0 });
  await noErrors();
});

test('one finger is the tool, and two fingers orbit and zoom', async ({ browser }) => {
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const { noErrors } = await open(page);
  const touch = await touchscreen(page);
  await touch('touchStart', [195, 420]);
  await advance(page, 2);
  await touch('touchMove', [205, 420]);
  await advance(page);
  const alone = await take(page);
  expect(phases(alone)).toEqual(['down pour', 'move pour', 'move pour']);

  await touch('touchStart', [205, 420], [255, 420]);
  await touch('touchMove', [155, 420], [305, 420]);
  await advance(page, 40);
  await touch('touchEnd');
  await advance(page);
  const both = phases(await take(page)).filter(Boolean);
  expect(both).toEqual(['cancel pour']);

  await touch('touchStart', [195, 420]);
  await advance(page);
  await touch('touchEnd');
  await advance(page);
  const after = await take(page);
  expect(phases(after)).toEqual(['down pour', 'up pour']);
  expect(Math.hypot(...after.frames[0]![0]!.origin)).toBeLessThan(Math.hypot(...alone.frames[0]![0]!.origin) * 0.8);
  await noErrors();
  await context.close();
});

test('every shortcut works, and none while a text field has the focus', async ({ page }) => {
  const { noErrors } = await open(page);
  const chosen = (group: string) => page.locator(`.${group} [aria-checked="true"]`).getAttribute('data-value');
  for (const [i, tool] of ['pour', 'grab', 'poke', 'cut', 'blow', 'wipe', 'tilt', 'orbit'].entries()) {
    await page.keyboard.press(`${i + 1}`);
    expect(await chosen('tools')).toBe(tool);
  }
  for (const [i, fluid] of FLUID_IDS.entries()) {
    await page.keyboard.press('qwer'[i]!);
    expect(await valueOf(page, 'pour.fluid')).toBe(fluid);
  }
  await page.keyboard.press('2');
  const size = await valueOf(page, 'tool.radius') as number;
  await page.keyboard.press(']');
  await page.keyboard.press(']');
  const larger = await valueOf(page, 'tool.radius') as number;
  expect(larger).toBeGreaterThan(size);
  await page.keyboard.press('[');
  expect(await valueOf(page, 'tool.radius')).toBeLessThan(larger);

  const pause = page.getByRole('button', { name: 'Pause' });
  await page.keyboard.press('Space');
  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(pause).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('s');
  expect(await valueOf(page, 'world.timeScale')).toBe(0.25);
  await page.keyboard.press('s');
  expect(await valueOf(page, 'world.timeScale')).toBe(1);
  await page.keyboard.press('h');
  await expect(page.locator('.toolbar')).toBeHidden();
  await page.keyboard.press('h');
  await expect(page.locator('.toolbar')).toBeVisible();

  await page.evaluate(() => {
    const { simulation } = window.__fluidFabric!;
    const actions: string[] = [];
    const dispatch = simulation.dispatch.bind(simulation);
    simulation.dispatch = (action) => {
      actions.push(action.type);
      return dispatch(action);
    };
    Object.assign(window, { actions });
  });
  await page.keyboard.press('z');
  await page.keyboard.press('Backspace');
  expect(await page.evaluate(() => (window as unknown as { actions: string[] }).actions)).toEqual(['undoTear', 'reset']);

  await openSection(page, 'pour');
  const before = await settingsOf(page);
  await row(page, 'pour.speed').locator('.value').focus();
  for (const key of ['1', 'q', 's', 'h', ']', 'Space']) await page.keyboard.press(key);
  expect(await settingsOf(page)).toEqual(before);
  expect(await chosen('tools')).toBe('grab');
  await expect(page.locator('.toolbar')).toBeVisible();
  await noErrors();
});

// ---------- panel ----------

test('starts with one closed section per group, and shows only the chosen fluid', async ({ page }) => {
  const { noErrors } = await open(page);
  await page.locator('.toolbar .settings').click();
  const groups = await page.locator('.panel details').evaluateAll((all) => all.map((one) => [(one as HTMLElement).dataset.group, (one as HTMLDetailsElement).open]));
  expect(groups.map(([group]) => group).sort()).toEqual([...new Set(SCHEMA.map(([, { group }]) => group))].sort());
  expect(groups.filter(([, isOpen]) => isOpen)).toEqual([]);
  await openSection(page, 'fluid');
  for (const fluid of FLUID_IDS) {
    await page.locator(`.fluids [data-value="${fluid}"]`).click();
    const visible = await page.locator('[data-setting^="fluid."]:visible').evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.setting!));
    expect(visible.length).toBeGreaterThan(5);
    expect(visible.filter((key) => !key.startsWith(`fluid.${fluid}.`))).toEqual([]);
  }
  await noErrors();
});

test('every setting is reached with Tab, changes with the keyboard, and has a name', async ({ page }) => {
  test.setTimeout(180_000);
  const { noErrors } = await open(page);
  await page.locator('.toolbar .settings').click();
  const changed = new Set<string>();

  /** Walks through the open section with Tab, and changes everything that it comes past. */
  const walk = async (group: string) => {
    const summary = section(page, group).locator('summary');
    if ((await section(page, group).getAttribute('open')) === null) {
      await summary.focus();
      await page.keyboard.press('Enter');
      await settle(page);
    }
    await summary.focus();
    for (;;) {
      await page.keyboard.press('Tab');
      const at = await page.evaluate((name) => {
        const element = document.activeElement as HTMLElement;
        if (!element.closest(`[data-group="${name}"]`)) return null;
        return {
          key: element.closest<HTMLElement>('[data-setting]')?.dataset.setting as SettingKey | undefined,
          field: element.matches('.value'),
          number: element.matches('.track input'),
          radio: element.matches('[role="radio"]'),
          hex: element.matches('.hex'),
        };
      }, group);
      if (!at) return;
      await expect(page.locator(':focus'), at.key ?? group).toHaveAccessibleName(/\S/);
      if (!at.key || changed.has(at.key) || !(at.number || at.radio || at.hex)) continue;
      const def = SETTINGS_SCHEMA[at.key];
      const before = await valueOf(page, at.key);
      if (at.hex) {
        await page.keyboard.type('#12ab34');
        await page.keyboard.press('Enter');
      } else await page.keyboard.press(def.kind === 'number' && before === def.max ? 'ArrowLeft' : 'ArrowRight');
      expect(await valueOf(page, at.key), at.key).not.toBe(before);
      changed.add(at.key);
    }
  };

  // The choice of the fluid comes last, because it hides the settings of the fluid before.
  changed.add('pour.fluid');
  for (const fluid of FLUID_IDS) {
    await page.locator(`.fluids [data-value="${fluid}"]`).click();
    await walk('fluid');
  }
  changed.delete('pour.fluid');
  for (const group of new Set(SCHEMA.map(([, { group: name }]) => name))) await walk(group);
  expect(SCHEMA.map(([key]) => key).filter((key) => !changed.has(key))).toEqual([]);
  await noErrors();
});

test('every control has an accessible name', async ({ page }) => {
  const { noErrors } = await open(page);
  await page.locator('.toolbar .settings').click();
  const controls = page.locator('#interface :is(button, input, summary, [role="slider"], [role="radiogroup"]), #scene');
  const count = await controls.count();
  expect(count).toBeGreaterThan(200);
  // Hidden controls have no name, so they are all shown first.
  await page.evaluate(() => {
    for (const part of document.querySelectorAll<HTMLElement>('#interface [hidden]')) part.hidden = false;
    for (const part of document.querySelectorAll('details')) {
      part.removeAttribute('name');
      part.open = true;
    }
    for (const part of document.querySelectorAll('.off, .gone')) part.classList.remove('off', 'gone');
  });
  for (let i = 0; i < count; i++) await expect(controls.nth(i)).toHaveAccessibleName(/\S/);
  await noErrors();
});

test('a slider follows the mouse with one applySettings per frame, and a double click restores the default', async ({ page }) => {
  const { noErrors } = await open(page);
  await openSection(page, 'pour');
  const slider = row(page, 'pour.speed').locator('.track input');
  const box = (await slider.boundingBox())!;
  const middle = box.y + box.height / 2;
  await advance(page);
  await take(page);
  await page.mouse.move(box.x + 10, middle);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, middle, { steps: 12 });
  const { max, min } = SETTINGS_SCHEMA['pour.speed'];
  expect(await valueOf(page, 'pour.speed')).toBeGreaterThan(min + (max - min) * 0.7);
  await advance(page, 2);
  await page.mouse.up();
  await advance(page);
  expect((await take(page)).applied).toEqual([{ frame: 0, keys: ['pour.speed'] }]);

  await page.mouse.dblclick(box.x + box.width * 0.5, middle);
  expect(await valueOf(page, 'pour.speed')).toBe(SETTINGS_SCHEMA['pour.speed'].default);
  await expect(row(page, 'pour.speed').locator('.row-reset')).toBeHidden();

  const field = row(page, 'pour.speed').locator('.value');
  await field.click();
  await page.keyboard.type('9999');
  await page.keyboard.press('Enter');
  expect(await valueOf(page, 'pour.speed')).toBe(max);
  await page.keyboard.type('nothing');
  await page.keyboard.press('Enter');
  expect(await valueOf(page, 'pour.speed')).toBe(max);
  await row(page, 'pour.speed').locator('.row-reset').click();
  expect(await valueOf(page, 'pour.speed')).toBe(SETTINGS_SCHEMA['pour.speed'].default);
  await noErrors();
});

test('the colour picker works with the mouse and with the keyboard', async ({ page }) => {
  const { noErrors } = await open(page);
  await openSection(page, 'object');
  const colour = row(page, 'object.color');
  await colour.locator('.colour-swatch').click();
  const area = colour.locator('.colour-area');
  const box = (await area.boundingBox())!;
  await page.mouse.click(box.x + box.width - 2, box.y + 10);
  const vivid = await valueOf(page, 'object.color') as string;
  const channels = [1, 3, 5].map((at) => parseInt(vivid.slice(at, at + 2), 16));
  expect(Math.max(...channels) - Math.min(...channels)).toBeGreaterThan(200);
  await area.focus();
  await page.keyboard.press('ArrowDown');
  const darker = await valueOf(page, 'object.color');
  expect(darker).not.toBe(vivid);
  await colour.locator('.hue').focus();
  await page.keyboard.press('End');
  expect(await valueOf(page, 'object.color')).not.toBe(darker);
  await noErrors();
});

test('a choice that rebuilds the simulation waits for the release', async ({ page }) => {
  const { noErrors } = await open(page);
  await openSection(page, 'quality');
  const same = () => page.evaluate(() => {
    const now = window.__fluidFabric!.simulation;
    const holder = window as unknown as { before?: unknown };
    const result = holder.before === undefined || holder.before === now;
    holder.before = now;
    return result;
  });
  await same();
  const low = row(page, 'quality.tier').locator('[data-value="low"]');
  await low.hover();
  await page.mouse.down();
  await advance(page, 2);
  expect(await valueOf(page, 'quality.tier')).toBe('auto');
  await page.mouse.up();
  expect(await valueOf(page, 'quality.tier')).toBe('low');
  await advance(page);
  expect(await same()).toBe(false);

  await low.focus();
  await page.keyboard.down('ArrowRight');
  await advance(page, 2);
  expect(await valueOf(page, 'quality.tier')).toBe('low');
  expect(await same()).toBe(true);
  await page.keyboard.up('ArrowRight');
  expect(await valueOf(page, 'quality.tier')).toBe('medium');

  await openSection(page, 'object');
  await row(page, 'object.kind').locator('[data-value="knot"]').focus();
  await page.keyboard.down('ArrowRight');
  expect(await valueOf(page, 'object.kind')).toBe('knot');
  await page.keyboard.up('ArrowRight');
  expect(await valueOf(page, 'object.kind')).toBe('sphere');
  await advance(page);
  await noErrors();
});

test('on a phone the panel is a sheet that a swipe closes', async ({ browser }) => {
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const { noErrors } = await open(page);
  const panel = page.locator('#panel');
  await expect(panel).toBeHidden();
  for (const button of await page.locator('.toolbar button').all()) {
    const { width, height } = (await button.boundingBox())!;
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(36);
  }
  await page.locator('.toolbar .settings').tap();
  await settle(page);
  const box = (await panel.boundingBox())!;
  expect([box.x, box.width, Math.round(box.y + box.height)]).toEqual([0, PHONE.width, PHONE.height]);
  expect(box.y).toBeGreaterThan(300);
  await expect(page.locator('.toolbar')).toHaveAttribute('inert', '');
  const touch = await touchscreen(page);
  await touch('touchStart', [150, box.y + 20]);
  await touch('touchMove', [150, box.y + 90]);
  await touch('touchMove', [150, box.y + 180]);
  await touch('touchEnd');
  await expect(panel).toBeHidden();
  await expect(page.locator('.toolbar')).not.toHaveAttribute('inert');
  await noErrors();
  await context.close();
});

// ---------- screens and messages ----------

test('says that holding pours, until that was done once', async ({ page }) => {
  const { noErrors } = await open(page);
  const hint = page.locator('.hint');
  await expect(hint).toHaveText('Press and hold to pour');
  await page.mouse.move(ON_KNOT.x, ON_KNOT.y);
  await page.mouse.down();
  await advance(page, 30);
  await page.mouse.up();
  await expect(hint).toBeHidden();
  await page.reload();
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await expect(page.locator('.toolbar')).toBeVisible();
  await expect(hint).toBeHidden();
  await page.evaluate(() => window.__fluidFabric!.ready);
  await noErrors();
});

test('shows that it is loading', async ({ page }) => {
  const errors = collectErrors(page);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route('**/assets/stub-*.js', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${server.url}?test=1&sim=stub`);
  await expect(page.locator('#loading')).toBeVisible();
  release();
  await expect(page.locator('#loading')).toHaveCount(0);
  await page.evaluate(() => window.__fluidFabric!.ready);
  expect(errors).toEqual([]);
});

for (const [code, title] of [
  ['device-lost', 'Lost contact'], ['out-of-memory', 'memory is full'], ['shader', 'did not start'],
] as const) {
  test(`stops and starts again after ${code}`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(`${server.url}?test=1&sim=stub&simError=${code}`);
    const screen = page.getByRole('alertdialog');
    await expect(screen).toContainText(title);
    await expect(screen.getByRole('button').first()).toBeFocused();
    await expect(page.locator('#interface')).toHaveAttribute('inert', '');
    await page.evaluate(async () => {
      await window.__fluidFabric!.ready;
      window.__fluidFabric!.patchSettings({ 'pour.speed': 1.2 });
      // The new simulation must not fail again.
      history.replaceState(null, '', location.href.replace(/&simError=[\w-]+/, ''));
    });
    await page.keyboard.press('Enter');
    await expect(screen).toHaveCount(0);
    await advance(page, 3);
    expect(await settingsOf(page)).toMatchObject({ 'pour.speed': 1.2, 'quality.tier': code === 'out-of-memory' ? 'low' : 'auto' });
    await expect(screen).toHaveCount(0);
    expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
  });
}

test('goes on after an unstable moment, and offers a reset', async ({ page }) => {
  const { noErrors } = await open(page, '&simError=unstable');
  await expect(page.locator('#notice')).toContainText('unstable');
  await page.getByRole('button', { name: 'Reset the scene' }).click();
  await expect(page.locator('#notice')).toBeHidden();
  await advance(page, 2);
  await noErrors();
});

test('says so when the browser has no WebGPU and no WebGL2', async ({ page }) => {
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined });
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto(`${server.url}?sim=stub`);
  await expect(page.getByRole('alertdialog')).toContainText('cannot draw the scene');
  expect(errors).toEqual([]);
});

test('rests every movement when the system asks for it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { noErrors } = await open(page);
  await openSection(page, 'fabric');
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await noErrors();
});

// ---------- screenshots ----------

test.describe('screenshots', () => {
  const shoot = async (page: Page, name: string) => {
    // Away from the controls, so that none shows its hover state.
    await page.mouse.move(4, page.viewportSize()!.height / 2);
    await advance(page, 40);
    await settle(page);
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}${name}.png` });
  };
  /** Pours along the top of the knot with the mouse. */
  const pour = async (page: Page) => {
    const { width, height } = page.viewportSize()!;
    const at = (i: number) => [width / 2 + height * (-0.06 + 0.0022 * i), height * 0.28] as const;
    await page.mouse.move(...at(0));
    await page.mouse.down();
    for (let i = 0; i < 25; i++) {
      await page.mouse.move(...at(i));
      await advance(page, 5);
    }
    await page.mouse.up();
  };

  test('desktop', async ({ page }) => {
    await page.setViewportSize(FULL_HD);
    const { noErrors } = await open(page);
    // The build once made the font rule invalid, which only shows here.
    expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Mona Sans');
    expect(await page.evaluate(() => [...document.fonts].map(({ status }) => status))).toEqual(['loaded']);
    await shoot(page, 'ui-desktop');
    await pour(page);
    await openSection(page, 'fluid');
    await shoot(page, 'ui-panel-fluid');
    await openSection(page, 'fabric');
    await shoot(page, 'ui-panel-fabric');
    await page.evaluate(() => window.__fluidFabric!.patchSettings({
      'background.colorA': '#17141c', 'background.colorB': '#2c2634', 'fabric.color': '#d8d2e0', 'object.color': '#5b5563',
    }));
    await shoot(page, 'ui-dark-scene');
    await noErrors();
  });

  test('phone', async ({ browser }) => {
    const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const { noErrors } = await open(page);
    await shoot(page, 'ui-phone');
    await openSection(page, 'fluid');
    await shoot(page, 'ui-phone-sheet');
    await noErrors();
    await context.close();
  });

  test('error', async ({ page }) => {
    const { noErrors } = await open(page, '&simError=device-lost');
    await settle(page);
    await page.screenshot({ path: `${SHOTS}ui-error.png` });
    await noErrors();
  });
});
