// One short pour that the app does by itself on the first visit, so that the scene shows at once what it is for.

import { OPENING_POINTER, type PointerQueue } from './frameInput';

const SECONDS = 1.7;
/** The scene stands still for a moment before the stream comes. */
const PAUSE = 0.35;
/** The choice of the tier can clear the scene, so the pour waits for it, but on a slow machine not longer than this. */
const PATIENCE = 2.2;
/** From the middle of the picture, in shares of the square that the object fills. */
const PATH = { from: -0.02, to: 0.13, up: 0.23 } as const;

interface Moment {
  /** Something is being loaded, and the scene may be made anew. */
  readonly busy: boolean;
  /** The tier for this machine is known. */
  readonly chosen: boolean;
  /** The visitor has done something in the scene. */
  readonly touched: boolean;
}

export class OpeningPour {
  private time = -PAUSE;
  private waited = 0;
  private pouring = false;
  private over: boolean;

  constructor(private readonly queue: PointerQueue, wanted: boolean) {
    this.over = !wanted;
  }

  frame(seconds: number, aspect: number, { busy, chosen, touched }: Moment): void {
    if (this.over) return;
    this.waited += seconds;
    // A pour that a new scene has cleared begins again.
    if (busy && !touched) this.time = -PAUSE;
    else if (chosen || this.waited > PATIENCE) this.time += Math.min(seconds, 0.05); // A long frame must not skip the pour.
    const pours = this.time > 0 && this.time <= SECONDS && !touched;
    if (pours || this.pouring) {
      const share = Math.min(1, Math.max(0, this.time / SECONDS));
      const square = Math.min(1, aspect);
      const x = 0.5 + ((PATH.from + (PATH.to - PATH.from) * share) * square) / aspect;
      this.queue.push({ pointerId: OPENING_POINTER, phase: !pours ? 'up' : this.pouring ? 'move' : 'down', x, y: 0.5 - PATH.up * square }, 'pour');
    }
    this.pouring = pours;
    this.over = touched || (chosen && !busy && this.time > SECONDS);
  }
}
