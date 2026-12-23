// Puts the interface together: name, toolbar, panel, first hint and tilt gauge.

import './styles/base.css';
import './styles/toolbar.css';
import './styles/panel.css';
import './styles/screens.css';
import type { AppState } from '../app/appState';
import type { Covered } from '../app/orbitCamera';
import { snap, type SettingsStore } from '../app/settingsStore';
import { FLUID_IDS, SETTINGS_SCHEMA, type FluidId } from '../contracts/settings';
import type { SimTool, Vec3 } from '../contracts/simulation';
import { el } from './dom';
import { paintDrop } from './drops';
import { createHint } from './hint';
import { createPanel, type AdapterInfo } from './panel/panel';
import { notify } from './screens';
import { createTiltGauge } from './tiltGauge';
import { brightness, titleColour } from './titleColour';
import { createToolbar, type Actions } from './toolbar';

export { TOOLS } from './icons';

interface Parts {
  readonly store: SettingsStore;
  readonly state: AppState;
  readonly actions: Actions;
  readonly adapter: () => AdapterInfo;
  /** The panel covers a part of the scene. */
  readonly onCovered: (covered: Covered) => void;
}

export interface Interface {
  /** The place at the top left, beside the name, for the library of part F6. It takes no room while it is empty. */
  readonly library: HTMLElement;
  toggleHidden(): void;
  /** Makes the tool in hand smaller (-1) or larger (1). */
  resizeTool(direction: -1 | 1): void;
  /** `down` is the direction of gravity as the camera sees it, with length 1. */
  frame(seconds: number, held: SimTool | null, down: Vec3): void;
}

export function createInterface({ store, state, actions, adapter, onCovered }: Parts): Interface {
  const root = document.querySelector<HTMLElement>('#interface')!;
  const drops = createDrops(store);
  const panel = createPanel({ store, drop: drops.create, adapter, onCovered });
  const toolbar = createToolbar({ store, state, actions, drop: drops.create, togglePanel: panel.toggle });
  panel.bindButton(toolbar.settingsButton, toolbar.element);
  const hint = createHint();
  const gauge = createTiltGauge(store, state);
  const library = el('div', { class: 'library' });

  const title = el('h1', {}, 'Fluid Fabric');
  followScene(store, title, drops.paint);
  keepKeysForTheScene(root);
  frameKeyboardFocus(document.querySelector<HTMLElement>('#scene')!);
  root.append(
    el('header', { class: 'corner' }, title, library),
    el('div', { class: 'dock' }, gauge.element, hint.element, toolbar.element),
    panel.element,
  );
  state.watch(({ interfaceHidden, paused, tool }, before) => {
    root.classList.toggle('hidden', interfaceHidden);
    root.inert = interfaceHidden;
    if (interfaceHidden && !before.interfaceHidden) notify('Press H to bring the interface back', { seconds: 2.5 });
    hint.update({ paused, pouring: tool === 'pour' });
  });

  return {
    library,
    toggleHidden: () => state.update({ interfaceHidden: !state.values.interfaceHidden }),
    resizeTool(direction) {
      // The rope is what the pour tool has for a size.
      const pouring = state.values.tool === 'pour';
      const key = pouring ? 'pour.radius' : 'tool.radius';
      const def = SETTINGS_SCHEMA[key];
      const step = Math.max(def.step, store.values[key] * 0.12);
      store.patch({ [key]: snap(def, store.values[key] + direction * step) });
      notify(`${pouring ? 'Rope' : 'Tool size'} ${store.values[key].toFixed(3)}`, { seconds: 1.2 });
    },
    frame(seconds, held, down) {
      hint.frame(seconds, held);
      gauge.frame(down);
    },
  };
}

/** Pictures of the fluids that stay up to date. */
function createDrops(store: SettingsStore) {
  const canvases: { readonly canvas: HTMLCanvasElement; readonly fluid: FluidId }[] = [];
  const surface = () => getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
  const paint = (fluids: readonly FluidId[] = FLUID_IDS) => {
    for (const { canvas, fluid } of canvases) if (fluids.includes(fluid)) paintDrop(canvas, fluid, store.values, surface());
  };
  store.subscribe((changed) => {
    const fluids = FLUID_IDS.filter((id) => (['color', 'gloss', 'transparency'] as const)
      .some((part) => changed.has(`fluid.${id}.${part}`)));
    if (fluids.length > 0) paint(fluids);
  });
  return {
    paint: () => paint(),
    create(fluid: FluidId) {
      const canvas = el('canvas', { class: 'drop', width: 72, height: 72, 'aria-hidden': 'true' });
      canvases.push({ canvas, fluid });
      return canvas;
    },
  };
}

/** The interface is light over a light background and dark over a dark one. The title has its own colour. */
function followScene(store: SettingsStore, title: HTMLElement, onChange: () => void): void {
  const update = () => {
    title.style.color = titleColour(store.values) ?? '';
    const { 'background.mode': mode, 'background.colorA': a, 'background.colorB': b } = store.values;
    const light = mode === 'solid' ? brightness(a) : (brightness(a) + brightness(b)) / 2;
    // Between the two limits the interface stays as it is, so that it does not flicker while a colour is dragged.
    const { dataset } = document.documentElement;
    dataset.background = mode;
    const next = light > 0.22 ? 'light' : light < 0.16 ? 'dark' : dataset.scene;
    if (next === dataset.scene) return;
    dataset.scene = next;
    onChange();
  };
  store.subscribe((changed) => {
    if (changed.has('background.mode') || changed.has('background.colorA') || changed.has('background.colorB')) update();
  });
  update();
  onChange();
}

/** A click does not move the focus to a button, so that Space goes on to pause. Tab still reaches every control. */
function keepKeysForTheScene(root: HTMLElement): void {
  root.addEventListener('mousedown', (event) => {
    if (!(event.target as Element).closest('button, summary')) return;
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
}

/**
 * The frame around the scene tells where the keys go, for whoever got there by keyboard. After a click, the browser would show
 * it at the first shortcut and keep it while the mouse is used, so this decides when the focus arrives.
 */
function frameKeyboardFocus(scene: HTMLElement): void {
  let returns = false;
  scene.addEventListener('focus', () => {
    if (!returns) scene.classList.toggle('keyboard', scene.matches(':focus-visible'));
    returns = false;
  });
  // The scene stays the active element while another window has the focus, and gets it back as it was.
  scene.addEventListener('blur', () => { returns = document.activeElement === scene; });
  for (const use of ['pointerdown', 'wheel']) scene.addEventListener(use, () => scene.classList.remove('keyboard'), { passive: true });
}
