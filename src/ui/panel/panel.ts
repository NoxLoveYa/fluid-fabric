// All settings, in one closed section per group. On a phone the panel is a sheet that comes up from the bottom.

import type { Covered } from '../../app/orbitCamera';
import type { SettingsStore } from '../../app/settingsStore';
import type { FluidId, SettingGroup, SettingKey, Settings } from '../../contracts/settings';
import { el } from '../dom';
import { icon } from '../icons';
import { createControl, type Control } from './controls';
import { optionLabel, sections, type Block } from './layout';

export interface AdapterInfo {
  readonly vendor: string;
  readonly architecture: string;
  readonly backend: 'webgpu' | 'webgl2';
}
interface Parts {
  readonly store: SettingsStore;
  readonly drop: (fluid: FluidId) => HTMLCanvasElement;
  readonly adapter: () => AdapterInfo;
  readonly onCovered: (covered: Covered) => void;
}

const PHONE = matchMedia('(max-width: 699px)');
/** The panel starts open where it leaves the object free, which fills the middle in a square as high as the screen. */
const hasRoom = () => (innerWidth - innerHeight) / 2 > 330;
/** Pixels between the object and the panel. */
const GAP = 12;
/** A sheet that is pulled down this far closes. */
const CLOSE_PULL = 80;

export function createPanel({ store, drop, adapter, onCovered }: Parts) {
  /** Called with what changed, or with null for the first time. */
  const updates: ((changed: ReadonlySet<SettingKey> | null) => void)[] = [];
  const body = el('div', { class: 'panel-body' }, ...sections().map(({ group, title, blocks }) => {
    const summary = el('span', { class: 'summary' });
    const section = el('details', { name: 'settings', 'data-group': group },
      el('summary', {}, el('span', { class: 'title' }, title), summary, icon('chevron')),
      el('div', { class: 'section-body' }, ...blocks.map((block) => createBlock(block, title))));
    if (group === 'quality') section.querySelector('.section-body')!.append(adapterLine(section));
    updates.push(() => summary.replaceChildren(...summaryOf(group, store.values)));
    section.addEventListener('toggle', () => section.open && section.scrollIntoView({ block: 'nearest' }));
    return section;
  }), aboutLine());

  function createBlock({ title, keys, when }: Block, context: string): HTMLElement {
    // The two decals have the same labels, so the block names them and not the section.
    const controls: Control[] = keys.map((key) => createControl({
      key, store, drop, context: key.startsWith('decal.') ? `decal ${key.includes('object') ? 'on the object' : 'on the fabric'}` : context,
    }));
    const element = el('div', { class: 'block' }, ...(title ? [el('h3', {}, title)] : []), ...controls.map((c) => c.element));
    updates.push((changed) => {
      // A new fabric also changes the defaults of its section.
      controls.forEach(({ update }, i) => (!changed || changed.has(keys[i]!) || changed.has('fabric.type')) && update());
      if (when) element.hidden = !when(store.values);
    });
    return element;
  }

  /** A laptop with two graphics cards can start on the slow one, and here the user can see that. */
  function adapterLine(section: HTMLDetailsElement): HTMLElement {
    const line = el('p', { class: 'note' });
    section.addEventListener('toggle', () => {
      const { vendor, architecture, backend } = adapter();
      const name = [vendor, architecture].filter(Boolean).join(' ') || 'an unnamed graphics card';
      line.textContent = `Runs on ${name} with ${backend === 'webgpu' ? 'WebGPU' : 'WebGL2'}. A change clears the scene.`;
    });
    return line;
  }

  const close = el('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close settings' }, icon('close'));
  const head = el('div', { class: 'panel-head' }, el('i', { class: 'grip', 'aria-hidden': 'true' }), el('h2', {}, 'Settings'), close);
  const element = el('aside', { class: 'panel surface', id: 'panel', 'aria-label': 'Settings' }, head, body);
  let open = false;
  let button: HTMLElement | null = null;
  let toolbar: HTMLElement | null = null;

  function setOpen(next: boolean): void {
    open = next;
    element.classList.toggle('open', open);
    element.inert = !open;
    button?.setAttribute('aria-expanded', String(open));
    cover();
  }
  /** The sheet lies over the toolbar. The object moves to stay in sight beside the panel or above the sheet. */
  function cover(): void {
    const sheet = open && PHONE.matches;
    document.documentElement.classList.toggle('sheet-open', sheet);
    if (toolbar) toolbar.inert = sheet;
    onCovered({
      bottom: sheet ? element.offsetHeight / innerHeight : 0,
      right: open && !sheet ? 1 - (element.offsetLeft - GAP) / innerWidth : 0,
    });
  }
  function toggle(): void {
    const byKeyboard = button?.matches(':focus-visible') ?? false;
    setOpen(!open);
    if (open && PHONE.matches && byKeyboard) close.focus();
  }
  function dismiss(): void {
    const hadFocus = element.contains(document.activeElement);
    setOpen(false);
    if (hadFocus) button?.focus();
  }
  close.addEventListener('click', dismiss);
  element.addEventListener('keydown', (event) => event.key === 'Escape' && dismiss());
  PHONE.addEventListener('change', () => setOpen(!PHONE.matches && hasRoom()));
  // A closed panel covers nothing, and must not undo what the open looks cover.
  const again = () => {
    if (open) cover();
  };
  new ResizeObserver(again).observe(element);
  addEventListener('resize', again);
  pullToClose(head, element, dismiss);

  // The pictures of the background modes use the colours of the user.
  updates.push(() => {
    element.style.setProperty('--a', store.values['background.colorA']);
    element.style.setProperty('--b', store.values['background.colorB']);
  });
  store.subscribe((changed) => updates.forEach((update) => update(changed)));
  updates.forEach((update) => update(null));

  return {
    element, toggle,
    bindButton(settingsButton: HTMLElement, bar: HTMLElement): void {
      button = settingsButton;
      toolbar = bar;
      setOpen(hasRoom());
    },
  };
}

/** Where the source and the licences are. The licences lie next to the page, also when it lies in a sub-folder. */
function aboutLine(): HTMLElement {
  // In a new tab, so that the scene stays.
  const link = (href: string, name: string) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, name);
  return el('p', { class: 'note about' },
    link('https://github.com/NoxLoveYa/fluid-fabric', 'Source code'), ' · Licences: ',
    link('./LICENSE.txt', 'GPL-3.0'), ', ', link('./licences.md', 'three.js'), ', ', link('./third-party.txt', 'others'), ', ',
    link('./OFL.txt', 'font'));
}

function pullToClose(handle: HTMLElement, sheet: HTMLElement, close: () => void): void {
  let from: number | null = null;
  const pull = (event: PointerEvent) => Math.max(0, event.clientY - (from ?? event.clientY));
  const end = () => {
    from = null;
    sheet.classList.remove('pulled');
    sheet.style.removeProperty('--pull');
  };
  handle.addEventListener('pointerdown', (event) => {
    if (!PHONE.matches || (event.target as Element).closest('button')) return;
    from = event.clientY;
    handle.setPointerCapture(event.pointerId);
    sheet.classList.add('pulled');
  });
  handle.addEventListener('pointermove', (event) => {
    if (from !== null) sheet.style.setProperty('--pull', `${pull(event)}px`);
  });
  handle.addEventListener('pointerup', (event) => {
    const far = pull(event) > CLOSE_PULL;
    end();
    if (far) close();
  });
  handle.addEventListener('pointercancel', end);
}

/** What a closed section says about itself. */
function summaryOf(group: SettingGroup, settings: Readonly<Settings>): (Node | string)[] {
  const dot = (...colours: string[]) => {
    const element = el('i', { class: 'dot' });
    element.style.background = colours.length > 1 ? `linear-gradient(135deg, ${colours[0]} 50%, ${colours[1]} 50%)` : colours[0]!;
    return element;
  };
  switch (group) {
    case 'fluid': return [optionLabel(settings['pour.fluid']), dot(settings[`fluid.${settings['pour.fluid']}.color`])];
    case 'fabric': return [optionLabel(settings['fabric.type']), dot(settings['fabric.color'])];
    case 'object': return [optionLabel(settings['object.kind']), dot(settings['object.color'])];
    case 'background': {
      const { 'background.mode': mode, 'background.colorA': a, 'background.colorB': b } = settings;
      if (mode === 'image') return [optionLabel(mode)];
      return [optionLabel(mode), mode === 'solid' ? dot(a) : dot(a, b)];
    }
    case 'style': return [optionLabel(settings['style.mode'])];
    case 'light': return [optionLabel(settings['light.environment'])];
    case 'decal': {
      const used = [settings['decal.object.pattern'], settings['decal.fabric.pattern']].filter((pattern) => pattern !== 'none');
      return [used.length > 0 ? used.map(optionLabel).join(', ') : 'None'];
    }
    case 'world': {
      const tilted = settings['world.tiltX'] !== 0 || settings['world.tiltZ'] !== 0;
      return [[settings['world.timeScale'] < 1 && 'Slow', tilted && 'Tilted'].filter(Boolean).join(', ')];
    }
    case 'quality': return [optionLabel(settings['quality.tier'])];
    default: return [];
  }
}
