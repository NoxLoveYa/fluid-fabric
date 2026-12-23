// The user's own files: choosing one in the settings, replacing it, and dropping one on the window.

import { ACCEPT, checkFile, describeFileProblem, kindOf, type AssetFiles } from '../../app/assets';
import { FILE_SETTINGS } from '../../app/persistence';
import type { SettingsStore } from '../../app/settingsStore';
import type { AssetSlot } from '../../contracts/persistence';
import type { SettingsPatch } from '../../contracts/settings';
import { el } from '../dom';
import { icon } from '../icons';
import { notify } from '../screens';
import { libraryIcon } from './icons';

const PLACES: Readonly<Record<AssetSlot, { readonly title: string; readonly text: string }>> = {
  objectModel: { title: 'Object', text: 'The fabric wraps around your model' },
  backgroundImage: { title: 'Background', text: 'Fills the room behind the object' },
  objectDecal: { title: 'On the object', text: 'A print under the fabric' },
  fabricDecal: { title: 'On the fabric', text: 'A print that stretches and tears' },
};
const IMAGE_SLOTS = ['backgroundImage', 'objectDecal', 'fabricDecal'] as const;

interface Parts {
  readonly store: SettingsStore;
  readonly files: AssetFiles;
  /** The settings panel, which gets a line for each file. */
  readonly panel: HTMLElement;
  /** Puts the file into the scene. Rejects when it cannot be used. */
  readonly show: (slot: AssetSlot, file: File) => Promise<void>;
}

export function createFiles({ store, files, panel, show }: Parts) {
  // ---------- choosing ----------

  const input = el('input', { type: 'file', hidden: true, 'aria-label': 'Choose a file' });
  let wanted: AssetSlot = 'objectModel';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void use(wanted, file);
    // Or the same file would not count as a change the next time.
    input.value = '';
  });
  function choose(slot: AssetSlot): void {
    wanted = slot;
    input.accept = ACCEPT[slot === 'objectModel' ? 'model' : 'image'];
    input.click();
  }

  async function use(slot: AssetSlot, file: File): Promise<void> {
    const setting = FILE_SETTINGS.find((one) => one.slot === slot)!;
    try {
      checkFile(slot, file);
      await show(slot, file);
    } catch (error) {
      notify(describeFileProblem(error), { stays: true, action: { label: 'Choose another', run: () => choose(slot) } });
      return;
    }
    const kept = await files.put(slot, file);
    store.patch({ [setting.key]: setting.needs } as SettingsPatch);
    showLines();
    if (!kept) notify('Your file is in the scene, but this browser could not keep it. After a reload it is gone.');
  }

  // An option that needs a file and has none asks for it. Until there is one, the scene stays as it was.
  store.subscribe((changed, before) => {
    for (const { key, needs, slot } of FILE_SETTINGS) {
      if (!changed.has(key) || store.values[key] !== needs || files.get(slot)) continue;
      store.patch({ [key]: before[key] } as SettingsPatch);
      choose(slot);
    }
    showLines();
  });

  // ---------- a line under the choice ----------

  const lines = FILE_SETTINGS.map(({ key, needs, instead, slot }) => {
    const name = el('span', { class: 'file-name' });
    const replace = el('button', { type: 'button', class: 'text-button', 'aria-label': `Replace the file, ${PLACES[slot].title}` }, 'Replace');
    const remove = el('button', { type: 'button', class: 'row-reset', 'aria-label': `Remove the file, ${PLACES[slot].title}` }, icon('close'));
    const line = el('div', { class: 'file-line', hidden: true }, name, replace, remove);
    replace.addEventListener('click', () => choose(slot));
    remove.addEventListener('click', () => {
      void files.remove(slot);
      store.patch({ [key]: instead } as SettingsPatch);
    });
    panel.querySelector(`[data-setting="${key}"]`)!.after(line);
    return () => {
      const file = files.get(slot);
      line.hidden = !file || store.values[key] !== needs;
      if (file) name.textContent = name.title = file.name;
    };
  });
  const showLines = () => lines.forEach((update) => update());

  // ---------- dropping ----------

  const zones = [...IMAGE_SLOTS, 'objectModel' as const].map((slot) => el('div', { class: 'drop-zone', 'data-slot': slot },
    el('div', { class: 'drop-card' }, libraryIcon(slot === 'objectModel' ? 'file' : 'picture'), el('strong', {}, PLACES[slot].title),
      el('span', {}, PLACES[slot].text))));
  const overlay = el('div', { class: 'drop-zones', hidden: true }, ...zones);
  const zoneAt = (event: DragEvent) => (event.target as Element).closest<HTMLElement>('.drop-zone');
  const mark = (zone: HTMLElement | null) => zones.forEach((one) => one.classList.toggle('over', one === zone));
  const holdsFile = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
  /** A stopped app takes no file. The drop is still caught, or the browser would open the file instead of the app. */
  const stopped = () => document.querySelector('.screen') !== null;

  addEventListener('dragenter', (event) => {
    if (!holdsFile(event)) return;
    event.preventDefault();
    if (stopped() || !overlay.hidden) return;
    // Browsers tell the type of a picture before it is dropped, and nothing about a model.
    const isImage = event.dataTransfer!.items[0]?.type.startsWith('image/') ?? false;
    zones.forEach((zone) => (zone.hidden = (zone.dataset.slot !== 'objectModel') !== isImage));
    overlay.hidden = false;
  });
  addEventListener('dragover', (event) => {
    if (!holdsFile(event)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = 'copy';
    mark(zoneAt(event));
  });
  // There is no element that the pointer enters when it leaves the window.
  addEventListener('dragleave', (event) => event.relatedTarget === null && (overlay.hidden = true));
  addEventListener('drop', (event) => {
    if (!holdsFile(event)) return;
    event.preventDefault();
    overlay.hidden = true;
    const file = event.dataTransfer!.files[0];
    if (!file || stopped()) return;
    const slot = zoneAt(event)?.dataset.slot as AssetSlot | undefined;
    const kind = kindOf(file);
    // The file decides: a model is always the object, and a picture that came without its type fills the background.
    void use(kind === 'model' ? 'objectModel' : kind === 'image' && slot === 'objectModel' ? 'backgroundImage' : slot ?? 'objectModel', file);
  });

  return { elements: [input, overlay], showLines };
}
