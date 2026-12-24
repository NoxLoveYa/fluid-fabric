// The library: looks, randomise, link, picture and video. A small bar beside the name, and a panel under it.

import './library.css';
import type { AssetFiles, ImageSlot } from '../../app/assets';
import { download, photograph, Recording, VIDEO_MAX_SECONDS } from '../../app/export';
import type { Covered } from '../../app/orbitCamera';
import { FILE_SETTINGS, lookPatch, SavedLooks, withoutFiles } from '../../app/persistence';
import { createRandom, createRandomiser } from '../../app/randomise';
import type { SettingsStore } from '../../app/settingsStore';
import { decodeLink, encodeLink } from '../../app/share';
import { el } from '../dom';
import type { ImportedModel } from '../importer';
import { notify } from '../screens';
import { createFiles } from './files';
import { libraryIcon } from './icons';
import { createLooks } from './looks';
import { replaceLook } from './replaceLook';

interface Parts {
  /** The empty place in the interface. */
  readonly slot: HTMLElement;
  readonly store: SettingsStore;
  readonly files: AssetFiles;
  /** Both reject when the file cannot be used, and the scene is as before. */
  readonly showPicture: (slot: ImageSlot, file: File) => Promise<void>;
  readonly showModel: (model: ImportedModel) => Promise<void>;
  readonly canvas: () => HTMLCanvasElement;
  /** Renders the scene as it is, without the cursor. */
  readonly draw: () => void;
  readonly onCovered: (covered: Covered) => void;
  readonly seed: number;
}

export interface Library {
  /** The keys of part F6. */
  readonly shortcuts: Readonly<Record<string, () => void>>;
  readonly recording: boolean;
  /** The import window is open, and it covers the scene. */
  readonly importing: boolean;
  /** Ends a recording and closes the import window. */
  stop(): void;
  /** Shows the look in the address of the page, if there is one. Without `changed`, it is the address of the start. */
  openLink(changed?: boolean): Promise<void>;
  /** Shows which files are there, after they were read from the last visit. */
  showFiles(): void;
}

const PHONE = matchMedia('(max-width: 699px)');
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function createLibrary({ slot, store, files, showPicture, showModel, canvas, draw, onCovered, seed }: Parts): Library {
  const root = document.querySelector<HTMLElement>('#interface')!;
  const nextLook = createRandomiser(createRandom(seed));
  const randomise = () => replaceLook(store, nextLook(), { message: 'A new random look' });

  // ---------- bar ----------

  const button = (name: string, picture: Parameters<typeof libraryIcon>[0], tip: string, key: string | null, run: () => void) => {
    const element = el('button', { type: 'button', 'aria-label': name, 'aria-keyshortcuts': key }, libraryIcon(picture),
      el('span', { class: 'tip', 'aria-hidden': 'true' }, tip, ...(key ? [el('kbd', {}, key)] : [])));
    element.addEventListener('click', run);
    return element;
  };
  const labelled = (element: HTMLButtonElement, text: string) => {
    element.querySelector('.icon')!.after(el('span', { class: 'label' }, text));
    return element;
  };
  const looksButton = labelled(button('Looks', 'looks', 'Presets, and the looks you saved', null, () => looks.toggle()), 'Looks');
  looksButton.setAttribute('aria-controls', 'looks');
  looksButton.setAttribute('aria-expanded', 'false');
  const video = button('Record video', 'video', 'Record a video', 'V', toggleRecording);
  const time = el('span', { class: 'time' });
  video.querySelector('.icon')!.after(el('i', { class: 'lamp' }), time);
  const bar = el('div', { class: 'library-bar surface', role: 'toolbar', 'aria-label': 'Looks and export' },
    looksButton,
    labelled(button('Randomise', 'random', 'Fabric, colours, light: all new', 'D', randomise), 'Random'),
    el('i', { class: 'rule' }),
    button('Copy link', 'share', 'Copy a link to this look', null, () => void copyLink()),
    button('Save picture', 'photo', 'Save a picture', 'P', () => void savePicture()), video);
  slot.append(bar);

  const looks = createLooks({
    store, saves: new SavedLooks(), hasFile: (place) => files.get(place) !== undefined,
    onToggle(open) {
      looksButton.setAttribute('aria-expanded', String(open));
      cover(open);
    },
  });
  root.append(looks.element);
  /** On a phone the sheet lies over the lower half, so the object moves up and the toolbar rests. */
  function cover(open: boolean): void {
    if (!PHONE.matches) return;
    document.querySelector<HTMLElement>('.toolbar')!.inert = open;
    onCovered({ bottom: open ? looks.element.offsetHeight / innerHeight : 0, right: 0 });
  }
  PHONE.addEventListener('change', () => looks.toggle(false));
  // The height of the sheet goes with the height of the screen.
  addEventListener('resize', () => looks.element.hidden || cover(true));

  const own = createFiles({ store, files, panel: root.querySelector<HTMLElement>('.panel')!, showPicture, showModel });
  document.body.append(...own.elements);

  // ---------- link ----------

  async function copyLink(): Promise<void> {
    const hash = await encodeLink(store.values);
    const withFiles = FILE_SETTINGS.some(({ key, needs }) => store.values[key] === needs);
    const note = withFiles ? '. Your own files are not part of it' : '';
    try {
      await navigator.clipboard.writeText(new URL(hash, location.href).href);
      notify(`Link copied${note}`, { seconds: withFiles ? 5 : 2.5 });
    } catch {
      // Without the permission to copy, the address bar is the place where everyone can.
      history.replaceState(null, '', hash);
      notify(`The link is in the address bar now, ready to copy${note}`);
    }
  }
  async function openLink(changed = false): Promise<void> {
    const look = await decodeLink(location.hash);
    if (look === null) return;
    if (look === 'damaged') {
      notify(changed ? 'This link is damaged, so nothing was changed.' : 'This link is damaged, so the scene starts with its default look.', { stays: true });
      return;
    }
    // A file with the same purpose in this browser is another file than the one that was meant.
    const { patch, missing } = withoutFiles(look, () => false);
    const note = 'This look uses a file that is not included in the link, so a stand-in is shown.';
    // At the start there is no look of the visitor yet, and nothing to go back to.
    if (changed) replaceLook(store, lookPatch(patch), { message: missing ? note : 'This look came from the link', problem: missing, stays: missing });
    else {
      store.patch(lookPatch(patch));
      if (missing) notify(note, { stays: true });
    }
  }
  addEventListener('hashchange', () => void openLink(true));

  // ---------- picture and video ----------

  async function savePicture(): Promise<void> {
    try {
      const { width, height } = canvas();
      download(await photograph(canvas(), draw), 'png');
      notify(`Picture saved, ${width} × ${height}`, { seconds: 2.5 });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  }

  let recording: Recording | null = null;
  function toggleRecording(): void {
    if (recording) return recording.stop();
    try {
      recording = new Recording(canvas());
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
      return;
    }
    const current = recording;
    const show = () => {
      time.textContent = clock(current.seconds);
      if (current.seconds >= VIDEO_MAX_SECONDS) current.stop();
    };
    const ticking = setInterval(show, 200);
    show();
    slot.classList.add('recording');
    video.setAttribute('aria-label', 'Stop recording');
    video.querySelector('.tip')!.firstChild!.textContent = 'Stop and save the video';
    notify('Recording. Press V to stop', { seconds: 2.5 });
    void current.done.then(({ blob, seconds }) => {
      download(blob, blob.type === 'video/mp4' ? 'mp4' : 'webm');
      notify(`Video saved, ${clock(seconds)}`, { seconds: 2.5 });
    }, () => notify('The video could not be written.')).finally(() => {
      clearInterval(ticking);
      recording = null;
      slot.classList.remove('recording');
      video.setAttribute('aria-label', 'Record video');
      video.querySelector('.tip')!.firstChild!.textContent = 'Record a video';
    });
  }
  // Nothing is drawn in a hidden tab, and the video would only show a frozen picture.
  document.addEventListener('visibilitychange', () => document.hidden && recording?.stop());

  return {
    shortcuts: { d: randomise, p: () => void savePicture(), v: toggleRecording },
    get recording() {
      return recording !== null;
    },
    get importing() {
      return own.importer.isOpen;
    },
    stop() {
      recording?.stop();
      own.importer.close();
    },
    openLink,
    showFiles: own.showLines,
  };
}
