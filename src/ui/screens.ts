// What the page says when there is no scene to show, and short messages over the scene.

import type { SimErrorCode } from '../contracts/simulation';
import { el, uniqueId } from './dom';

const MESSAGE_SECONDS = 6;

const loading = document.querySelector<HTMLElement>('#loading')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const covered = () => document.querySelectorAll<HTMLElement>('#scene, #interface');

export function hideLoading(): void {
  loading.classList.add('gone');
  loading.addEventListener('transitionend', () => loading.remove(), { once: true });
  document.documentElement.dataset.ready = '';
}

// ---------- short messages ----------

interface NoticeOptions {
  /** Waits until the user closes it. */
  readonly stays?: boolean;
  readonly seconds?: number;
  readonly action?: { readonly label: string; readonly run: () => void };
  readonly link?: { readonly label: string; readonly href: string } | undefined;
}
let hideTimer = 0;

export function notify(message: string, { stays, seconds = MESSAGE_SECONDS, action, link }: NoticeOptions = {}): void {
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
  if (link) notice.append(el('a', { class: 'text-button', href: link.href }, link.label));
  if (stays && !link) {
    const close = el('button', { type: 'button', class: 'text-button quiet' }, 'Dismiss');
    close.addEventListener('click', hideNotice);
    notice.append(close);
  }
  notice.hidden = false;
  if (!stays) hideTimer = window.setTimeout(hideNotice, seconds * 1000);
}

function hideNotice(): void {
  clearTimeout(hideTimer);
  notice.hidden = true;
  // Whoever looks for a message must not find one that is over: the loading message would come back after every quick task.
  notice.replaceChildren();
}

// ---------- full screens ----------

interface ScreenAction {
  readonly label: string;
  readonly run: () => void | Promise<void>;
}

function showScreen(title: string, text: string, detail: string | null, actions: readonly ScreenAction[]): void {
  hideNotice();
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
    for (const part of covered()) part.inert = false;
    document.querySelector<HTMLElement>('#scene')!.focus();
  }
  for (const part of covered()) part.inert = true;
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
  const again = { label: 'Start again', run: () => restart(false) };
  const low = { label: 'Start at low quality', run: () => restart(true) };
  showScreen(...STOPPED[code], detail, code === 'out-of-memory' ? [low, again] : [again]);
}
