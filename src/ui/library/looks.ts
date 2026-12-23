// The panel with the presets and the looks that are saved in this browser. On a phone it is a sheet.

import { cleanName, lookPatch, MAX_SAVES, NAME_LENGTH, withoutFiles, differences, type SavedLooks } from '../../app/persistence';
import { PRESETS } from '../../app/presets';
import type { SettingsStore } from '../../app/settingsStore';
import type { AssetSlot, SavedLook } from '../../contracts/persistence';
import { defaultSettings, type SettingKey, type SettingsPatch } from '../../contracts/settings';
import { el } from '../dom';
import { icon } from '../icons';
import { notify } from '../screens';
import { replaceLook } from './replaceLook';
import { paintLook } from './thumbnail/paint';

/** What the presets look like in the app. scripts/look-pictures.mjs takes them. */
const PICTURES = import.meta.glob<string>('./pictures/*.webp', { eager: true, query: '?url', import: 'default' });

interface Parts {
  readonly store: SettingsStore;
  readonly saves: SavedLooks;
  readonly hasFile: (slot: AssetSlot) => boolean;
  readonly onToggle: (open: boolean) => void;
}
interface Tile {
  readonly element: HTMLElement;
  readonly button: HTMLButtonElement;
  readonly patch: SettingsPatch;
}
const PROBLEMS = {
  full: `There is no room for another look. Delete one first.`,
  blocked: 'This browser does not let the app store anything, so the look was not saved.',
} as const;
const NOT_DELETED = 'This browser does not let the app change what it has stored, so the look was not deleted.';
/** `crypto.randomUUID` is missing on a plain http address, this is not. */
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

export function createLooks({ store, saves, hasFile, onToggle }: Parts) {
  let open = false;
  /** Pictures that still have to be painted. One for each frame, so that the scene goes on moving. */
  const waiting: (() => void)[] = [];
  let painting = false;
  const presets = PRESETS.map(({ id, name, patch }) => createTile(id, name, patch, PICTURES[`./pictures/${id}.webp`]));
  let own: Tile[] = [];

  const ownTitle = el('h3', {}, 'Yours');
  const ownGrid = el('div', { class: 'looks', role: 'group', 'aria-label': 'Your looks' });
  const name = el('input', {
    type: 'text', class: 'look-name', maxlength: NAME_LENGTH, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name for the look',
  });
  const form = el('form', { class: 'save-look' }, name, el('button', { type: 'submit', class: 'text-button' }, 'Save look'));
  const close = el('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close looks' }, icon('close'));
  const element = el('aside', { class: 'looks-panel surface', id: 'looks', 'aria-label': 'Looks', hidden: true },
    el('div', { class: 'panel-head' }, el('h2', {}, 'Looks'), close),
    el('div', { class: 'panel-body' },
      el('div', { class: 'looks', role: 'group', 'aria-label': 'Presets' }, ...presets.map((tile) => tile.element)), ownTitle, ownGrid),
    form);

  // ---------- pictures ----------

  function paintNext(): void {
    painting = waiting.length > 0 && open;
    element.toggleAttribute('data-painting', painting);
    if (!painting) return;
    waiting.shift()!();
    requestAnimationFrame(paintNext);
  }

  /** A preset comes with a picture. The user's own looks are painted, so that a save stays small. */
  function pictureOf(patch: SettingsPatch, file?: string): HTMLElement {
    if (file) return el('img', { class: 'look-picture', src: file, alt: '', width: 320, height: 240, loading: 'lazy', decoding: 'async', draggable: 'false' });
    const canvas = el('canvas', { class: 'look-picture', 'aria-hidden': 'true', width: 4, height: 3 });
    waiting.push(() => paintLook(canvas, { ...defaultSettings(), ...patch }));
    return canvas;
  }

  function createTile(id: string, title: string, patch: SettingsPatch, file?: string, ...more: Node[]): Tile {
    const button = el('button', { type: 'button', class: 'look', 'data-look': id, 'aria-label': title }, pictureOf(patch, file), el('span', { class: 'label' }, title));
    button.addEventListener('click', () => {
      const { patch: usable, missing } = withoutFiles(patch, hasFile);
      const message = missing ? 'A file that belongs to this look is no longer here, so a stand-in is shown.' : `Now showing ${title}`;
      replaceLook(store, lookPatch(usable), { message, problem: missing });
    });
    return { element: el('div', { class: 'look-tile' }, button, ...more), button, patch };
  }

  // ---------- saves ----------

  const nextName = () => {
    const taken = new Set(saves.list().map((save) => save.name));
    let number = 1;
    while (taken.has(`Look ${number}`)) number++;
    return `Look ${number}`;
  };
  function showSaves(): void {
    const list = saves.list().sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    own = list.map((save) => {
      const remove = el('button', { type: 'button', class: 'look-delete', 'aria-label': `Delete ${save.name}` }, icon('close'));
      remove.addEventListener('click', () => deleteSave(save));
      return createTile(save.id, save.name, save.patch, undefined, remove);
    });
    ownGrid.replaceChildren(...own.map((tile) => tile.element));
    ownTitle.hidden = ownGrid.hidden = own.length === 0;
    name.placeholder = nextName();
    mark();
    if (open && !painting) paintNext();
  }
  function deleteSave(save: SavedLook): void {
    const problem = saves.remove(save.id);
    showSaves();
    name.focus({ preventScroll: true });
    if (problem) notify(NOT_DELETED);
    else notify(`${save.name} is deleted`, { action: { label: 'Undo', run: () => restoreSave(save) } });
  }
  function restoreSave(save: SavedLook): void {
    const problem = saves.put(save);
    showSaves();
    if (problem) notify(PROBLEMS[problem]);
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = cleanName(name.value) || nextName();
    const problem = saves.put({ id: newId(), name: title, savedAt: new Date().toISOString(), patch: differences(store.values) });
    if (problem) {
      notify(saves.list().length >= MAX_SAVES ? `You have ${MAX_SAVES} looks, and there is no room for more. Delete one first.` : PROBLEMS[problem]);
      return;
    }
    name.value = '';
    showSaves();
    own[0]?.element.scrollIntoView({ block: 'nearest' });
  });
  // Another tab of the app writes to the same storage.
  addEventListener('storage', showSaves);

  // ---------- which one is on ----------

  function mark(): void {
    for (const { button, patch } of [...presets, ...own]) {
      const whole = lookPatch(patch);
      const isOn = (Object.keys(whole) as SettingKey[]).every((key) => store.values[key] === whole[key]);
      button.setAttribute('aria-pressed', String(isOn));
    }
  }
  store.subscribe(() => open && mark());

  function toggle(next = !open): void {
    if (next === open) return;
    const hadFocus = element.contains(document.activeElement);
    open = next;
    element.hidden = !open;
    if (open) {
      mark();
      paintNext();
    }
    onToggle(open);
    if (hadFocus) document.querySelector<HTMLElement>('[aria-controls="looks"]')?.focus();
  }
  close.addEventListener('click', () => toggle(false));
  element.addEventListener('keydown', (event) => event.key === 'Escape' && toggle(false));
  showSaves();
  return { element, toggle };
}
