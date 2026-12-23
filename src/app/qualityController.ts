// Keeps the picture smooth. It picks a tier once, from the first seconds, because a new tier clears the scene. After that
// it moves up and down a short row of levels that change nothing in the scene.

import { TIER_SPECS } from '../contracts/quality';
import type { TierId } from '../contracts/settings';
import type { SimBudget } from '../contracts/simulation';

/** The work of one frame has to fit into this. Faster displays get more frames when there is time left. */
const FRAME_MS = 1000 / 60;
/** After a longer pause the tab was hidden, and the time says nothing about the graphics card. */
const LONGEST_FRAME = 1;
const SMOOTHING_SECONDS = 0.2;
const DOWN_SECONDS = 0.5;
const UP_SECONDS = 5;
/** A step up that is over budget within this time was a mistake. */
const TRIAL_SECONDS = 8;
/** After a mistake the load has to fall by this much before the same step is tried again. */
const EASIER = 0.8;
/** Frame intervals show no load below the pace of the display, so there the next try waits, each time twice as long. */
const RETRY_SECONDS = 60;
/** The GPU time is a mean over 60 frames, and right after a step most of them are from before it. */
const SETTLE_FRAMES = { gpu: 60, intervals: 15 } as const;
/** Load at which a step follows. A frame interval is never shorter than the display allows, so a load of 1 is good there. */
const LIMITS = { gpu: { over: 1, under: 0.7 }, intervals: { over: 1.15, under: 1.04 } } as const;

/** WebGL2 has only Lite, so there is nothing to pick. */
export type FittingTier = Exclude<TierId, 'lite'>;

export interface QualityLevel {
  /** Part of the pixel ratio that the display and the tier allow. */
  readonly sharpness: number;
  readonly fluidScale: number;
  readonly budget: SimBudget;
}

/** From the best level to the cheapest one. What the eye notices least comes first. */
export function levelsOf(tier: TierId): readonly QualityLevel[] {
  const { fluidScale, fabricIterations, maxParticles } = TIER_SPECS[tier];
  let level: QualityLevel = { sharpness: 1, fluidScale, budget: { fabricIterations, maxLiveParticles: maxParticles } };
  const levels = [level];
  const add = (change: Partial<QualityLevel>) => levels.push((level = { ...level, ...change }));
  add({ sharpness: 0.85 });
  add({ sharpness: 0.7 });
  add({ fluidScale: fluidScale * 0.7 });
  for (let i = fabricIterations - 1; i >= 1; i--) add({ budget: { ...level.budget, fabricIterations: i } });
  for (const part of [0.75, 0.5]) add({ budget: { ...level.budget, maxLiveParticles: Math.round(maxParticles * part) } });
  return levels;
}

export class QualityController {
  private at = 0;
  private source: 'gpu' | 'intervals' = 'intervals';
  private frameMs = FRAME_MS;
  private load: number | null = null;
  private settling = 0;
  private stalled = false;
  private over = 0;
  private under = 0;
  private sinceStep = 0;
  /** The load just before the latest step up. */
  private loadBeforeUp: number | null = null;
  /** The load at the best level, when it was too much. */
  private loadAtTop: number | null = null;
  /** The latest step up that had to be taken back. */
  private mistake: { readonly level: number; readonly load: number; readonly wait: number } | null = null;

  constructor(private readonly levels: readonly QualityLevel[]) {}

  get level(): QualityLevel {
    return this.levels[this.at]!;
  }

  /**
   * Takes the time since the last frame, and the GPU time of one frame where the browser tells it.
   * True when there is a new level.
   */
  frame(seconds: number, gpuMs: number | null): boolean {
    if (seconds <= 0 || seconds > LONGEST_FRAME) return false;
    const source = gpuMs === null ? 'intervals' : 'gpu';
    if (source !== this.source) {
      this.source = source;
      this.measureAgain();
    }
    this.sinceStep += seconds;
    if (this.settling > 0) {
      this.settling--;
      return false;
    }
    const load = gpuMs === null ? (seconds * 1000) / this.frameMs : gpuMs / FRAME_MS;
    // One long frame is the browser clearing its memory, and two in a row are a trend.
    this.stalled = !this.stalled && this.load !== null && load > this.load * 3;
    if (this.stalled) return false;
    this.load = this.load === null ? load : this.load + (load - this.load) * (1 - Math.exp(-seconds / SMOOTHING_SECONDS));
    const limits = LIMITS[source];
    this.over = this.load > limits.over ? this.over + seconds : 0;
    this.under = this.load < limits.under ? this.under + seconds : 0;
    if (this.over >= DOWN_SECONDS) return this.stepDown(this.load);
    if (this.under >= UP_SECONDS) return this.stepUp(this.load);
    return false;
  }

  private stepDown(load: number): boolean {
    if (this.loadBeforeUp !== null && this.sinceStep < TRIAL_SECONDS) {
      const wait = this.mistake?.level === this.at ? this.mistake.wait * 2 : RETRY_SECONDS;
      this.mistake = { level: this.at, load: this.loadBeforeUp, wait };
    }
    this.loadBeforeUp = null;
    if (this.at === 0) this.loadAtTop = load;
    if (this.at < this.levels.length - 1) return this.moveTo(this.at + 1);
    // All steps together changed nothing, so something else sets the pace: a slow display, or a phone that saves power.
    if (this.source === 'intervals' && this.loadAtTop !== null && load > this.loadAtTop * 0.93) {
      this.frameMs *= load;
      this.loadAtTop = this.mistake = null;
      return this.moveTo(0);
    }
    return false;
  }

  private stepUp(load: number): boolean {
    const next = this.at - 1;
    if (next < 0) return false;
    if (this.mistake?.level === next) {
      const { load: before, wait } = this.mistake;
      if (this.source === 'gpu' ? load > before * EASIER : this.sinceStep < wait) return false;
    }
    this.loadBeforeUp = load;
    return this.moveTo(next);
  }

  private moveTo(level: number): true {
    this.at = level;
    this.sinceStep = 0;
    this.measureAgain();
    return true;
  }

  private measureAgain(): void {
    this.load = null;
    this.over = this.under = 0;
    this.settling = SETTLE_FRAMES[this.source];
  }
}

/** A new visitor waits for this, so it is short. */
const PROBE_SECONDS = 1.2;

/** Measures Medium for a moment and says which tier fits this machine. */
export class TierProbe {
  private frames = 0;
  private seconds = 0;
  private readonly loads = { gpu: [] as number[], intervals: [] as number[] };

  /** Null until the time is over. */
  frame(seconds: number, gpuMs: number | null): FittingTier | null {
    // The first frames still build shaders.
    if (seconds <= 0 || seconds > LONGEST_FRAME || this.frames++ < 20) return null;
    this.seconds += seconds;
    this.loads.intervals.push((seconds * 1000) / FRAME_MS);
    if (gpuMs !== null) this.loads.gpu.push(gpuMs / FRAME_MS);
    if (this.seconds < PROBE_SECONDS) return null;
    const { gpu, intervals } = this.loads;
    const loads = (gpu.length > intervals.length / 4 ? gpu : intervals).sort((a, b) => a - b);
    const load = loads[loads.length >> 1]!;
    // High costs a little more than twice as much as Medium, and the scene is still without fluid here.
    return load < 0.3 ? 'high' : load > 1.6 ? 'low' : 'medium';
  }
}
