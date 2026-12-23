// Keeps the work of the worker inside real time: when its ticks take too long, fewer particles may live, or the fluid
// turns to slow motion. The automatic quality of the page cannot see this, since the frames of the page stay on time.

import { TICK_RATE } from '../contracts/quality';

/** Never fewer, unless the budget asks for it. */
export const FEWEST = 1200;
/** Share of the real time of a tick that its work may take, and below which there is room again. */
const OVER = 0.8;
const ROOM = 0.65;
const SMOOTHING_SECONDS = 0.5;
const OVER_SECONDS = 0.3;
const ROOM_SECONDS = 2;
/** Share of the cap that goes in a second, and particles that come back in a second. */
const FALL = 0.3;
const RISE = 150;
/** A frame counts for this long and this share at most, so that one slow frame moves little. */
const LONGEST = 1 / 30;
const WORST = 2;

export class ParticleCap {
  private cap = Infinity;
  private share = 0;
  private over = 0;
  private room = 0;

  /** The most particles that may live, when the budget asks for `asked`. */
  limit(asked: number): number {
    return Math.min(asked, Math.floor(this.cap));
  }

  /**
   * After a frame: the milliseconds of its work, its ticks, the seconds since the frame before and the particles that
   * live now.
   */
  measure(workMs: number, ticks: number, seconds: number, live: number, asked: number): void {
    if (ticks <= 0) return;
    const step = Math.min(LONGEST, Math.max(0, seconds));
    const sample = Math.min(WORST, (workMs * TICK_RATE) / (ticks * 1000));
    this.share += (sample - this.share) * (1 - Math.exp(-step / SMOOTHING_SECONDS));
    this.over = this.share > OVER ? this.over + step : 0;
    this.room = this.share < ROOM ? this.room + step : 0;
    const cap = this.limit(asked) < asked ? this.cap : asked;
    if (this.over >= OVER_SECONDS && live > FEWEST) {
      this.cap = Math.max(FEWEST, Math.min(cap, live) * (1 - FALL * step));
    } else if (this.room >= ROOM_SECONDS && live >= 0.9 * cap) {
      // Only when the cap is what holds the fluid back: the time of fewer particles says nothing about more.
      this.cap = cap + RISE * step;
    }
    if (this.cap >= asked) this.cap = Infinity;
  }
}
