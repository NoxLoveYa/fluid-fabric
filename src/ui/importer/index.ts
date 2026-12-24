// The window in which a model of the user is chosen, looked at, turned and brought into the scene. It exists only while it is
// open. Until "Import" has worked, nothing in the scene changes.

import './importer.css';
import { ACCEPT, checkFile, describeFileProblem, FORMAT_LIST } from '../../app/assets';
import { loadObject, placeObject } from '../../app/loadObject';
import { AS_IT_CAME, DIRECTIONS, simplifyTurns } from '../../app/placement';
import type { SettingsStore } from '../../app/settingsStore';
import { UPLOAD_MAX_BYTES, UPLOAD_MAX_TRIANGLES, UPLOAD_READ_TRIANGLES, type ModelPlacement, type ObjectMeshData } from '../../contracts/geometry';
import { el, uniqueId } from '../dom';
import { icon } from '../icons';
import { radioGroup } from '../radioGroup';
import { coverPage, say } from '../screens';
import { importerIcon, sleeveDrawing } from './icons';
import type { Preview } from './preview';

export interface ImportedModel {
  readonly file: File;
  readonly placement: ModelPlacement;
  /** The model after its turns, so that the file need not be read again. */
  readonly object: ObjectMeshData;
}
interface Parts {
  readonly store: SettingsStore;
  /** Puts the model into the scene and keeps it. Rejects when the fabric cannot be built, and the scene is as before. */
  readonly use: (model: ImportedModel) => Promise<void>;
}
export interface Importer {
  /** Empty, or with a file that is read at once. In an open window the file takes the place of the one that is there. */
  open(file?: File, placement?: ModelPlacement): void;
  close(): void;
  readonly isOpen: boolean;
}

const CAN_DROP = matchMedia('(any-hover: hover)');
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)');
/** After this long the window says that a large model takes time. */
const SLOW_MS = 4000;
const TURNS = [
  { axis: 'x', name: 'tip', label: 'Tip forward', said: 'Tipped forward' },
  { axis: 'y', name: 'spin', label: 'Turn', said: 'Turned to the right' },
  { axis: 'z', name: 'roll', label: 'Roll', said: 'Rolled to the left' },
] as const;
const DIRECTION_LABELS = { auto: 'Automatic', y: 'Upright', x: 'Sideways', z: 'Front to back' } as const;
const DIRECTION_NOTES = { y: 'from bottom to top', x: 'from side to side', z: 'from front to back' } as const;

let hasLookedAround = false;

const count = (value: number) => value.toLocaleString('en');
const triangles = ({ indices, simplifiedFrom }: ObjectMeshData) =>
  `${count(indices.length / 3)} triangles${simplifiedFrom ? `, simplified from ${count(simplifiedFrom)}` : ''}`;
const size = (bytes: number) => (bytes < 2 ** 20 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 2 ** 20).toFixed(1)} MB`);

export function createImporter({ store, use }: Parts): Importer {
  let window_: ReturnType<typeof createWindow> | null = null;
  function close(): void {
    if (!window_) return;
    const closing = window_;
    window_ = null;
    closing.close();
  }
  return {
    open(file, placement) {
      window_ ??= createWindow({ store, use, close });
      if (file) void window_.read(file, placement);
    },
    close,
    get isOpen() {
      return window_ !== null;
    },
  };
}

function createWindow({ store, use, close }: Parts & { readonly close: () => void }) {
  const settings = store.values;
  const opener = document.activeElement;
  const titleId = uniqueId('importer');

  /** The model that is shown. It stays while another file is read, and comes back when that is stopped. */
  let model: { readonly file: File; readonly mesh: ObjectMeshData; placement: ModelPlacement; placed: ObjectMeshData } | null = null;
  let preview: Preview | null = null;
  /** Goes up with everything that makes an answer that is still on its way worthless. */
  let round = 0;
  /** Ends the worker of a reading whose answer nobody waits for any more. */
  let reading: AbortController | null = null;
  let isBusy = false;
  let slowTimer = 0;

  // ---------- frame ----------

  const input = el('input', { type: 'file', hidden: true, accept: ACCEPT.model, 'aria-label': 'Choose a model' });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) void read(file);
  });
  const button = (text: string, className: string, run: () => void) => {
    const element = el('button', { type: 'button', class: className }, text);
    element.addEventListener('click', run);
    return element;
  };
  const chooseButton = (text: string, className = 'button') => button(text, className, () => input.click());
  const closeButton = el('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close' }, icon('close'));
  closeButton.addEventListener('click', close);
  const content = el('div', { class: 'importer-content' });
  const cancel = button('Cancel', 'button plain', close);
  const stop = button('Stop', 'button plain', () => {
    round++;
    reading?.abort();
    if (model) showReady();
    else showEmpty();
    say('Stopped');
  });
  const accept = button('Import', 'button', () => void bring());
  const dialog = el('div', { class: 'importer-window surface', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: -1 },
    el('header', {}, el('h2', { id: titleId }, 'Import a model'), closeButton),
    content,
    el('footer', {}, el('p', {}, 'Colours and textures in the file are not used.'), cancel, stop, accept),
    input);
  for (const [name, key] of [['--a', 'background.colorA'], ['--b', 'background.colorB'], ['--object', 'object.color'], ['--fabric', 'fabric.color']] as const) {
    dialog.style.setProperty(name, settings[key]);
  }
  dialog.dataset.background = settings['background.mode'];
  const element = el('div', { class: 'importer' }, dialog);

  element.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !isBusy) close();
    if (event.key !== 'Tab') return;
    const stops = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled, [tabindex="-1"], [aria-disabled="true"]), [tabindex="0"]')]
      .filter((stop) => stop.checkVisibility());
    const edge = event.shiftKey ? stops[0] : stops.at(-1);
    if (document.activeElement !== edge && document.activeElement !== dialog) return;
    event.preventDefault();
    stops.at(event.shiftKey ? -1 : 0)?.focus();
  });

  // ---------- dragging ----------

  /** Whatever part of the page is under the pointer, the file goes to the window. */
  const gone = new AbortController();
  const drag = (type: 'dragenter' | 'dragover' | 'dragleave' | 'drop', isOver: boolean) => addEventListener(type, (event) => {
    if (type === 'dragleave' && event.relatedTarget !== null) return;
    if (!event.dataTransfer?.types.includes('Files')) return;
    dialog.classList.toggle('over', isOver && !isBusy);
    const file = type === 'drop' ? event.dataTransfer.files[0] : undefined;
    if (file && !isBusy) void read(file);
  }, { signal: gone.signal });
  drag('dragenter', true);
  drag('dragover', true);
  drag('dragleave', false);
  drag('drop', false);

  // ---------- states ----------

  function show(state: 'empty' | 'reading' | 'problem' | 'ready', focus: HTMLElement, stage: HTMLElement, ...side: Node[]): void {
    clearTimeout(slowTimer);
    if (state !== 'ready') {
      preview?.dispose();
      preview = null;
    }
    // The focus moves only when it would be lost, and not away from whoever is at the header.
    const hadFocus = document.activeElement !== closeButton;
    dialog.dataset.state = state;
    accept.hidden = state !== 'ready';
    cancel.hidden = state === 'reading';
    stop.hidden = state !== 'reading';
    content.replaceChildren(stage, el('p', { class: 'importer-over', 'aria-hidden': 'true' }, 'Let go to read it'), el('div', { class: 'importer-side' }, ...side));
    if (hadFocus) focus.focus({ preventScroll: true });
  }

  /** The place of the model, while there is none. */
  const waiting = () => el('div', { class: 'importer-stage' }, sleeveDrawing());
  /** The button does the same for the keyboard. */
  const waitingForFile = () => {
    const stage = waiting();
    stage.addEventListener('click', () => input.click());
    return stage;
  };

  function showEmpty(): void {
    const choose = chooseButton('Choose a file');
    show('empty', choose, waitingForFile(),
      el('h3', { class: 'headline' }, CAN_DROP.matches ? 'Drop a model anywhere' : 'Bring your own model'),
      el('p', {}, 'The fabric wraps around it, whatever its size.'), choose,
      el('dl', {},
        el('dt', {}, 'Files'), el('dd', {}, `${FORMAT_LIST}, with everything in one file`),
        el('dt', {}, 'Size'), el('dd', {}, `Up to ${UPLOAD_MAX_BYTES / 2 ** 20} MB and ${UPLOAD_READ_TRIANGLES / 1e6} million triangles. Above ${count(UPLOAD_MAX_TRIANGLES)} the model is simplified`),
        el('dt', {}, 'Privacy'), el('dd', {}, 'The file stays in this browser')));
  }

  function showReading(file: File): void {
    const note = el('p', {}, size(file.size));
    show('reading', stop, waiting(), el('h3', { class: 'headline' }, `Reading ${file.name}`), note);
    slowTimer = window.setTimeout(() => {
      note.textContent = `${size(file.size)}. A large model takes a moment.`;
    }, SLOW_MS);
    say(`Reading ${file.name}`);
  }

  function showProblem(title: string, error: unknown): void {
    const text = describeFileProblem(error);
    const choose = chooseButton('Choose another file');
    show('problem', choose, waitingForFile(), el('h3', { class: 'headline' }, title), el('p', {}, text), choose,
      ...(model ? [button(`Back to ${model.file.name}`, 'button plain', showReady)] : []));
    say(`${title}. ${text}`);
  }

  async function read(file: File, placement: ModelPlacement = AS_IT_CAME): Promise<void> {
    const mine = ++round;
    reading?.abort();
    const { signal } = (reading = new AbortController());
    try {
      checkFile('objectModel', file);
      showReading(file);
      const mesh = await loadObject({ kind: 'upload', file }, signal);
      const placed = await placeObject(mesh, placement);
      if (mine !== round) return;
      model = { file, mesh, placement, placed };
    } catch (error) {
      if (mine === round) showProblem('This file does not work', error);
      return;
    }
    showReady();
    say(`${file.name} is ready. ${triangles(model.mesh)}`);
  }

  // ---------- ready ----------

  function showReady(): void {
    const { file, mesh } = model!;
    const stage = el('div', { class: 'importer-stage', tabindex: 0, role: 'application', 'aria-label': 'Preview of the model. Arrow keys turn the view' });

    const turns = TURNS.map(({ axis, name, label, said }) => {
      const element = el('button', { type: 'button' }, importerIcon(name), el('span', { class: 'label' }, label));
      element.addEventListener('click', () => {
        void place({ ...model!.placement, turns: simplifyTurns([...model!.placement.turns, axis]) });
        say(said);
      });
      return element;
    });
    const reset = button('Reset', 'text-button quiet', () => {
      void place({ ...model!.placement, turns: [] });
      say('As it is in the file');
    });
    const directions = radioGroup({
      label: 'Fabric direction', className: 'tiles directions',
      options: DIRECTIONS.map((axis) => ({
        value: axis, label: DIRECTION_LABELS[axis], content: [importerIcon(axis), el('span', { class: 'label' }, DIRECTION_LABELS[axis])],
      })),
      onSelect: (axis) => void place({ ...model!.placement, axis }),
    });
    const note = el('p', { class: 'direction-note' });
    const update = () => {
      const { placement, placed } = model!;
      reset.setAttribute('aria-disabled', String(placement.turns.length === 0));
      reset.tabIndex = placement.turns.length === 0 ? -1 : 0;
      directions.show(placement.axis);
      if (placed.topology.kind !== 'sleeve') return;
      note.textContent = `The sleeve runs ${DIRECTION_NOTES[placed.topology.axis]}${placement.axis === 'auto' ? ', along the longest side' : ''}.`;
    };
    async function place(placement: ModelPlacement): Promise<void> {
      const mine = ++round;
      const current = model!;
      current.placement = placement;
      const placed = await placeObject(current.mesh, placement);
      if (mine !== round) return;
      current.placed = placed;
      update();
      preview?.place(placement.turns, placed);
    }
    update();

    show('ready', accept, stage,
      el('div', { class: 'importer-file' },
        el('div', {}, el('strong', { class: 'name', title: file.name }, file.name), el('span', {}, `${triangles(mesh)}, ${size(file.size)}`)),
        chooseButton('Replace', 'text-button')),
      el('section', {}, el('div', { class: 'importer-head' }, el('h3', {}, 'Position'), reset),
        el('div', { class: 'turns', role: 'group', 'aria-label': 'Quarter turns' }, ...turns)),
      el('section', {}, el('h3', {}, 'Fabric direction'), directions.element, note));
    void openPreview(stage, mesh);
  }

  async function openPreview(stage: HTMLElement, mesh: ObjectMeshData): Promise<void> {
    preview?.dispose();
    preview = null;
    try {
      const { createPreview } = await import('./preview');
      const made = await createPreview(stage, mesh, settings, () => REDUCED_MOTION.matches);
      // The window can be closed, or show something else, by now.
      if (!stage.isConnected || element.inert) return made.dispose();
      preview = made;
      made.place(model!.placement.turns, model!.placed);
      stage.classList.add('drawn');
      if (hasLookedAround) return;
      const hint = el('p', { class: 'importer-hint', 'aria-hidden': 'true' }, 'Drag to look around');
      stage.append(hint);
      stage.addEventListener('pointerdown', () => {
        hasLookedAround = true;
        hint.remove();
      }, { once: true });
    } catch (error) {
      console.warn(error);
      stage.append(el('p', {}, 'This browser cannot show a preview now. You can still turn the model and import it.'));
    }
  }

  // ---------- into the scene ----------

  function setBusy(next: boolean): void {
    isBusy = next;
    dialog.setAttribute('aria-busy', String(next));
    content.inert = next;
    accept.disabled = cancel.disabled = closeButton.disabled = next;
    // A button that is out of use loses the focus, and Escape and Tab with it.
    if (next) dialog.focus();
    accept.textContent = next ? 'Importing' : 'Import';
  }

  async function bring(): Promise<void> {
    const { file, placement, mesh } = model!;
    const mine = ++round;
    setBusy(true);
    say(`Importing ${file.name}`);
    try {
      // Made anew, because the last click can still be on its way to `placed`.
      await use({ file, placement, object: await placeObject(mesh, placement) });
      if (mine === round) close();
    } catch (error) {
      if (mine !== round) return;
      setBusy(false);
      showProblem('The fabric does not fit this model', error);
    }
  }

  // ---------- opening and closing ----------

  const uncover = coverPage();
  document.body.append(element);
  showEmpty();

  return {
    read,
    close(): void {
      round++;
      reading?.abort();
      clearTimeout(slowTimer);
      gone.abort();
      element.inert = true;
      element.classList.add('leaving');
      dialog.removeAttribute('aria-modal');
      uncover();
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
      // What opened the window can be gone, such as the button that a line with the file has replaced.
      if (document.activeElement !== opener || opener === document.body) document.querySelector<HTMLElement>('#scene')!.focus();
      void Promise.allSettled(element.getAnimations({ subtree: false }).map((animation) => animation.finished)).then(() => {
        preview?.dispose();
        preview = null;
        model = null;
        element.remove();
      });
    },
  };
}
