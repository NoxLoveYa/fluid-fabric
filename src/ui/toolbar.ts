// The bar at the bottom: eight tools, four fluids, and the actions on the scene.

import type { AppState } from '../app/appState';
import type { SettingsStore } from '../app/settingsStore';
import { FLUID_IDS, type FluidId } from '../contracts/settings';
import { el } from './dom';
import { icon, TOOLS, type IconName } from './icons';
import { radioGroup } from './radioGroup';

export const FLUID_LABELS: Readonly<Record<FluidId, string>> = { ink: 'Ink', water: 'Water', glue: 'Glue', jelly: 'Jelly' };
const FLUID_KEYS = 'QWER';

export interface Actions {
  readonly togglePause: () => void;
  readonly toggleSlow: () => void;
  readonly undo: () => void;
  readonly reset: () => void;
}
interface Parts {
  readonly store: SettingsStore;
  readonly state: AppState;
  readonly actions: Actions;
  readonly drop: (fluid: FluidId) => HTMLCanvasElement;
  readonly togglePanel: () => void;
}

/** Shown by CSS on hover and with keyboard focus. Screen readers get the name and the key from the button. */
function tip(text: string, key?: string): HTMLElement {
  return el('span', { class: 'tip', 'aria-hidden': 'true' }, text, ...(key ? [el('kbd', {}, key)] : []));
}
const label = (text: string) => el('span', { class: 'label' }, text);

export function createToolbar({ store, state, actions, drop, togglePanel }: Parts) {
  const tools = radioGroup({
    label: 'Tool',
    className: 'tools',
    options: TOOLS.map(({ id, label: name, tip: text }, i) => ({
      value: id, label: name, shortcut: `${i + 1}`, content: [icon(id), label(name), tip(text, `${i + 1}`)],
    })),
    onSelect: (tool) => state.update({ tool }),
  });
  const fluids = radioGroup({
    label: 'Fluid',
    className: 'fluids',
    options: FLUID_IDS.map((fluid, i) => ({
      value: fluid, label: FLUID_LABELS[fluid], shortcut: FLUID_KEYS[i], content: [
        drop(fluid), label(FLUID_LABELS[fluid]), tip(`Pour ${FLUID_LABELS[fluid].toLowerCase()}`, FLUID_KEYS[i]),
      ],
    })),
    // Someone who picks a fluid wants to pour it.
    onSelect: (fluid) => {
      store.patch({ 'pour.fluid': fluid });
      state.update({ tool: 'pour' });
    },
  });

  const action = (name: string, picture: IconName, text: string, key: string, run: () => void) => {
    const button = el('button', { type: 'button', 'aria-label': name, 'aria-keyshortcuts': key },
      icon(picture), label(name), tip(text, key));
    button.addEventListener('click', run);
    return button;
  };
  const pause = action('Pause', 'pause', 'Hold time still', 'Space', actions.togglePause);
  const slow = action('Slow', 'slow', 'A quarter of the speed', 'S', actions.toggleSlow);
  const undo = action('Undo', 'undo', 'Mend the last tear', 'Z', () => state.values.undoDepth > 0 && actions.undo());
  const reset = action('Reset', 'reset', 'Clean, whole fabric. Settings stay', 'Backspace', actions.reset);

  const settings = el('button', { type: 'button', class: 'settings', 'aria-label': 'Settings', 'aria-controls': 'panel' },
    icon('settings'), label('Settings'), tip('Change nearly everything'));
  settings.addEventListener('click', togglePanel);

  const element = el('div', { class: 'toolbar surface', role: 'toolbar', 'aria-label': 'Tools' },
    tools.element, el('div', { class: 'pair' },
      fluids.element, el('div', { class: 'actions', role: 'group', 'aria-label': 'Scene' }, pause, slow, undo, reset),
      settings));

  const showSettings = () => {
    fluids.show(store.values['pour.fluid']);
    slow.setAttribute('aria-pressed', String(store.values['world.timeScale'] < 1));
  };
  store.subscribe((changed) => (changed.has('pour.fluid') || changed.has('world.timeScale')) && showSettings());
  showSettings();
  state.watch(({ tool, paused, undoDepth }) => {
    tools.show(tool);
    pause.setAttribute('aria-pressed', String(paused));
    pause.querySelector('.icon')!.replaceWith(icon(paused ? 'play' : 'pause'));
    // Not `disabled`: that would drop the keyboard focus when the last step is undone.
    undo.setAttribute('aria-disabled', String(undoDepth === 0));
  });

  return { element, settingsButton: settings };
}
