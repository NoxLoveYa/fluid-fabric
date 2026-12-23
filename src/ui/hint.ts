// "Press and hold to pour", until the visitor has done it once.

import type { SimTool } from '../contracts/simulation';
import { el } from './dom';

const SEEN_KEY = 'fluid-fabric.poured.v1';
/** A click is shorter than this, and has not shown that holding pours. */
const HELD_SECONDS = 0.25;

/** True until the visitor has poured for the first time. */
export const isFirstVisit = () => !stored(false);

/** Storage can be switched off, and then the hint comes back with the next visit. */
function stored(write: boolean): boolean {
  try {
    if (write) localStorage.setItem(SEEN_KEY, '1');
    return localStorage.getItem(SEEN_KEY) !== null;
  } catch {
    return false;
  }
}

export function createHint() {
  const text = el('span', {}, 'Press and hold to pour');
  const element = el('p', { class: 'hint surface' }, el('i', { class: 'press', 'aria-hidden': 'true' }), text);
  let done = stored(false);
  let paused = false;
  let pouring = true;
  let heldFor = 0;
  const show = () => {
    const gone = !paused && (done || !pouring);
    element.classList.toggle('gone', gone);
    // While it fades out it keeps its words.
    if (gone) return;
    text.textContent = paused ? 'Paused' : 'Press and hold to pour';
    element.classList.toggle('still', paused);
  };
  show();

  return {
    element,
    /** The same place says when time stands still, because then nothing that is poured appears. */
    update(now: { readonly paused: boolean; readonly pouring: boolean }): void {
      ({ paused, pouring } = now);
      show();
    },
    frame(seconds: number, held: SimTool | null): void {
      if (done || paused) return;
      heldFor = held === 'pour' ? heldFor + seconds : 0;
      if (heldFor < HELD_SECONDS) return;
      done = true;
      stored(true);
      show();
    },
  };
}
