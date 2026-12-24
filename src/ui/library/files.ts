// The user's own files: choosing one in the settings, replacing it, and dropping one on the window.

import { ACCEPT, checkFile, describeFileProblem, kindOf, type AssetFiles, type ImageSlot } from '../../app/assets';
import { FILE_SETTINGS } from '../../app/persistence';
import type { SettingsStore } from '../../app/settingsStore';
import type { ModelPlacement } from '../../contracts/geometry';
import type { AssetSlot } from '../../contracts/persistence';
import type { SettingsPatch } from '../../contracts/settings';
import { el } from '../dom';
import { icon } from '../icons';
import { createImporter, type ImportedModel } from '../importer';
import { notify, say } from '../screens';
import { libraryIcon } from './icons';

const PLACES: Readonly<Record<AssetSlot, { readonly title: string; readonly text: string }>> = {
  objectModel: { title: 'Import a model', text: 'You can turn it before the fabric goes on' },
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
  /** Both put the file into the scene, and reject when it cannot be used. */
  readonly showPicture: (slot: ImageSlot, file: File) => Promise<void>;
  readonly showModel: (model: ImportedModel) => Promise<void>;
}

export function createFiles({ store, files, panel, showPicture, showModel }: Parts) {
  // ---------- choosing ----------

  const input = el('input', { type: 'file', hidden: true, accept: ACCEPT.image, 'aria-label': 'Choose a picture' });
  let wanted: ImageSlot = 'backgroundImage';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void usePicture(wanted, file);
    // Or the same file would not count as a change the next time.
    input.value = '';
  });
  function choose(slot: AssetSlot): void {
    if (slot === 'objectModel') return importer.open();
    wanted = slot;
    input.click();
  }
  const importer = createImporter({
    store,
    async use(model) {
      await showModel(model);
      say(`${model.file.name} is in the scene`);
      await keep('objectModel', model.file, model.placement);
    },
  });

  async function usePicture(slot: ImageSlot, file: File): Promise<void> {
    try {
      checkFile(slot, file);
      await showPicture(slot, file);
    } catch (error) {
      notify(describeFileProblem(error), { stays: true, action: { label: 'Choose another', run: () => choose(slot) } });
      return;
    }
    await keep(slot, file);
  }
  async function keep(slot: AssetSlot, file: File, placement?: ModelPlacement): Promise<void> {
    const setting = FILE_SETTINGS.find((one) => one.slot === slot)!;
    const kept = await files.put(slot, file, placement);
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

  const importButton = el('button', { type: 'button', class: 'text-button import-model' }, libraryIcon('file'), 'Import a model');
  importButton.addEventListener('click', () => importer.open());

  const lines = FILE_SETTINGS.map(({ key, needs, instead, slot }) => {
    const name = el('span', { class: 'file-name' });
    const replace = el('button', { type: 'button', class: 'text-button', 'aria-label': `Replace the file, ${PLACES[slot].title}` }, 'Replace');
    const remove = el('button', { type: 'button', class: 'row-reset', 'aria-label': `Remove the file, ${PLACES[slot].title}` }, icon('close'));
    const line = el('div', { class: 'file-line', hidden: true }, name, replace, remove);
    if (slot === 'objectModel') {
      const change = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Edit the position and the fabric direction' }, 'Edit');
      change.addEventListener('click', () => importer.open(files.get(slot), files.placement));
      replace.before(change);
    }
    replace.addEventListener('click', () => choose(slot));
    remove.addEventListener('click', () => {
      void files.remove(slot);
      store.patch({ [key]: instead } as SettingsPatch);
    });
    panel.querySelector(`[data-setting="${key}"]`)!.after(line, ...(slot === 'objectModel' ? [importButton] : []));
    return () => {
      const file = files.get(slot);
      line.hidden = !file || store.values[key] !== needs;
      // The line has "Replace" for the same purpose.
      if (slot === 'objectModel') importButton.hidden = !line.hidden;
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
  /**
   * A stopped app takes no file, and the import window takes its own. The drop is still caught, or the browser would open the
   * file instead of the app.
   */
  const covered = () => document.querySelector('[aria-modal="true"]') !== null;

  addEventListener('dragenter', (event) => {
    if (!holdsFile(event)) return;
    event.preventDefault();
    if (covered() || !overlay.hidden) return;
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
    if (!file || covered()) return;
    const slot = zoneAt(event)?.dataset.slot as AssetSlot | undefined;
    const kind = kindOf(file);
    // The file decides: a model is always the object, and a picture that came without its type fills the background.
    if (kind === 'image') void usePicture(slot && slot !== 'objectModel' ? slot : 'backgroundImage', file);
    // The window also says what is wrong with a file of another kind.
    else importer.open(file);
  });

  return { elements: [input, overlay], showLines, importer };
}
