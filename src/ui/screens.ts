// What the page says when there is no scene to show, and short messages over the scene.

import { isOutOfMemory } from '../app/outOfMemory';
import type { SimErrorCode } from '../contracts/simulation';
import { el, uniqueId } from './dom';

const MESSAGE_SECONDS = 6;

const loading = document.querySelector<HTMLElement>('#loading')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
/** Always in the page. Many screen readers say nothing about text that appears together with its element. */
const spoken = document.querySelector<HTMLElement>('#spoken')!;

export function say(message: string): void {
  spoken.textContent = message;
}

/** Takes the page behind a window out of reach, until the answer is called. */
export function coverPage(): () => void {
  hideNotice();
  const covered = document.querySelectorAll<HTMLElement>('#scene, #interface');
  for (const part of covered) part.inert = true;
  return () => {
    // A stopped app can have taken the place of the window.
    if (document.querySelector('.screen')) return;
    // The interface stays out of reach when the user had hidden it.
    for (const part of covered) part.inert = part.classList.contains('hidden');
  };
}

export function hideLoading(): void {
  loading.classList.add('gone');
  // Not on 'transitionend': with reduced motion there is no transition.
  setTimeout(() => loading.remove(), 500);
  document.documentElement.dataset.ready = '';
}

// ---------- short messages ----------

interface NoticeOptions {
  /** Waits until the user closes it. */
  readonly stays?: boolean;
  readonly seconds?: number;
  readonly action?: { readonly label: string; readonly run: () => void };
}
let hideTimer = 0;

export function notify(message: string, { stays, seconds = MESSAGE_SECONDS, action }: NoticeOptions = {}): void {
  clearTimeout(hideTimer);
  notice.replaceChildren(el('p', {}, message));
  if (action) {
    const button = el('button', { type: 'button', class: 'text-button' }, action.label);
    button.addEventListener('click', () => {
      hideNotice();
      action.run();
    });
    notice.append(button);
  }
  if (stays) {
    const close = el('button', { type: 'button', class: 'text-button quiet' }, 'Dismiss');
    close.addEventListener('click', hideNotice);
    notice.append(close);
  }
  notice.hidden = false;
  say(message);
  if (!stays) hideTimer = window.setTimeout(hideNotice, seconds * 1000);
}

function hideNotice(): void {
  clearTimeout(hideTimer);
  notice.hidden = true;
  // Whoever looks for a message must not find one that is over: the loading message would come back after every quick task.
  notice.replaceChildren();
  say('');
}

// ---------- full screens ----------

interface ScreenAction {
  readonly label: string;
  readonly run: () => void | Promise<void>;
}

function showScreen(title: string, text: string, detail: string | null, actions: readonly ScreenAction[]): void {
  const uncover = coverPage();
  const [titleId, textId] = [uniqueId('screen'), uniqueId('screen')];
  const buttons = actions.map(({ label, run }, i) => {
    const button = el('button', { type: 'button', class: i === 0 ? 'button' : 'button plain' }, label);
    button.addEventListener('click', async () => {
      for (const other of buttons) other.disabled = true;
      screen.setAttribute('aria-busy', 'true');
      try {
        await run();
        close();
      } catch (error) {
        for (const other of buttons) other.disabled = false;
        screen.removeAttribute('aria-busy');
        note.textContent = error instanceof Error ? error.message : String(error);
        note.hidden = false;
        button.focus();
      }
    });
    return button;
  });
  const note = el('p', { class: 'detail', hidden: detail === null }, detail ?? '');
  const screen = el(
    'div', { class: 'screen', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId, 'aria-describedby': textId },
    el('div', { class: 'screen-body' },
      // The same thread as on the loading screen, now broken.
      brokenThread(), el('h2', { id: titleId }, title), el('p', { id: textId }, text),
      el('div', { class: 'screen-actions' }, ...buttons), note),
  );
  function close(): void {
    screen.remove();
    // A new screen can have taken its place.
    if (document.querySelector('.screen')) return;
    uncover();
    document.querySelector<HTMLElement>('#scene')!.focus();
  }
  document.body.append(screen);
  buttons[0]!.focus();
}

function brokenThread(): SVGSVGElement {
  const holder = document.createElement('div');
  holder.innerHTML = `<svg class="broken" viewBox="0 0 160 56" width="160" height="56" fill="none" aria-hidden="true"
    stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 14h58c13 0 14 9 12 21-.8 5 1 8 4 10"/>
    <path d="M156 14h-47c-9 0-13 3-12 11"/></svg>`;
  return holder.firstElementChild as SVGSVGElement;
}

export function showNoGraphics(): void {
  showScreen(
    'This browser cannot draw the scene',
    'Fluid Fabric needs WebGPU or WebGL2. Update the browser, or turn on hardware acceleration in its settings.',
    null, [{ label: 'Try again', run: () => new Promise(() => location.reload()) }],
  );
}

const STOPPED: Readonly<Record<SimErrorCode, readonly [title: string, text: string]>> = {
  'device-lost': [
    'Lost contact with the graphics card',
    'This can happen after sleep, a driver update or heavy load. Your settings are kept, and the scene starts clean.',
  ],
  'out-of-memory': [
    'The graphics memory is full',
    'Close other tabs that show 3D or video, or start again at low quality. Your settings are kept.',
  ],
  shader: [
    'The simulation did not start',
    'The graphics driver refused a part of it. Starting again often helps, and so does a newer driver.',
  ],
  unstable: [
    'The simulation stopped',
    'The motion grew too wild to follow. Your settings are kept, and the scene starts clean.',
  ],
};

/** For errors that the simulation survives. */
export const describeProblem = (code: SimErrorCode, message: string) =>
  (code === 'unstable' ? 'The motion became unstable. If the scene looks wrong, reset it.' : message);

/** For fatal errors. The screen closes when `restart` is done, and says why when it fails. */
export function showStopped(code: SimErrorCode, detail: string, restart: (lowQuality: boolean) => Promise<void>): void {
  // When the memory runs out during the restart, the screen for that takes the place of this one.
  const run = (lowQuality: boolean) => () => restart(lowQuality).catch((error: unknown) => {
    if (!isOutOfMemory(error)) throw error;
    showStopped('out-of-memory', error instanceof Error ? error.message : String(error), restart);
  });
  const again = { label: 'Start again', run: run(false) };
  const low = { label: 'Start at low quality', run: run(true) };
  showScreen(...STOPPED[code], detail, code === 'out-of-memory' ? [low, again] : [again]);
}

/** For a start that failed. There is nothing to restart yet, so both ways load the page again. */
export function showStartFailed(error: unknown): void {
  const reload = (lowQuality: boolean) => () => new Promise<void>(() => {
    if (lowQuality) {
      const address = new URL(location.href);
      address.searchParams.set('tier', 'low');
      history.replaceState(null, '', address);
    }
    location.reload();
  });
  const again = { label: 'Try again', run: reload(false) };
  const low = { label: 'Start at low quality', run: reload(true) };
  if (isOutOfMemory(error)) showScreen(...STOPPED['out-of-memory'], null, [low, again]);
  else {
    showScreen(
      'The scene did not start',
      'Something went wrong while it was being set up. Trying again often helps. If it does not, start at low quality.',
      null, [again, low],
    );
  }
}
