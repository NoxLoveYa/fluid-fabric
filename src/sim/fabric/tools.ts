// The held pointers of the fabric tools: grab, poke and blow. No GPU here.

import type { PointerSample, SimTool, Vec3 } from '../../contracts/simulation';
import type { Settings } from '../../contracts/settings';
import { MAX_TOOLS, type ToolUniform } from './params';
import type { FabricHit, PickRay } from './picking';

export const FABRIC_TOOLS: ReadonlySet<SimTool> = new Set(['grab', 'poke', 'blow', 'cut']);
/** Farthest that a pinched point follows the pointer. */
const MAX_PULL = 1.2;
/** Fastest that it follows, in units per second of fabric time: a flick is a fast drag, at any frame rate. */
const GRAB_SPEED = 3;
/** Acceleration of the air at full strength, in units per second squared. */
const AIR = 60;
/** Seconds since a release for a fabric that nothing has held. */
const NEVER_HELD = 1e6;

interface Held {
  sample: PointerSample;
  /** `cameraForward` at the moment of the down, which the drag plane faces. */
  readonly facing: Vec3;
  /** The pinched vertex and where it was; 'pending' until the pick of the down has arrived. */
  grab: { readonly vertex: number; readonly point: Vec3; readonly normal: Vec3 } | 'pending' | null;
  /** Where the pinched vertex is to be at the end of the last frame. */
  at?: Vec3;
  /** The place on the rest shape that a poke pushes into. */
  poke: Vec3 | null;
  /** Which down this is, so that the cut tool joins the places of one stroke only. */
  readonly stroke: number;
}

/** A ray to pick, and what the answer is for. */
export interface PickRequest {
  readonly ray: PickRay;
  readonly pointerId: number;
  /** hit: the pointerHit event. grab: the vertex to pinch. poke: the place to push. cut: a place to cut. */
  readonly purpose: 'hit' | 'grab' | 'poke' | 'cut';
  readonly held: Held | null;
  /** cut: the stroke that the place is on. */
  readonly stroke?: number;
}

/** Places of the cut tool that may wait for a pick; more than this and the oldest are dropped. */
const MAX_WAITING_CUTS = 24;

export class FabricTools {
  private readonly held = new Map<number, Held>();
  /** Picks that wait for a frame with room. */
  private requests: PickRequest[] = [];
  private idle = NEVER_HELD;
  private strokes = 0;

  /** Takes the samples of one frame. */
  handle(samples: readonly PointerSample[], cameraForward: Vec3): void {
    const latest = new Map<number, PointerSample>();
    for (const sample of samples) {
      const { pointerId, phase, tool } = sample;
      latest.set(pointerId, sample);
      // Every place that the cut tool passes is picked, the last one of its stroke included.
      const cutting = this.held.get(pointerId);
      if (tool === 'cut' && phase !== 'down' && phase !== 'hover' && phase !== 'cancel' && cutting) this.requestCut(sample, cutting.stroke);
      if (phase === 'up' || phase === 'cancel') {
        this.held.delete(pointerId);
        continue;
      }
      if (phase === 'hover') continue;
      if (phase === 'down') {
        const held: Held = { sample, facing: cameraForward, grab: tool === 'grab' ? 'pending' : null, poke: null, stroke: ++this.strokes };
        this.held.set(pointerId, held);
        if (held.grab) this.request(sample, 'grab', held);
        if (tool === 'cut') this.requestCut(sample, held.stroke);
      }
      // A move without a down belongs to a pointer that a reset has let go.
      const held = this.held.get(pointerId);
      if (held) held.sample = sample;
    }
    for (const sample of latest.values()) {
      this.request(sample, 'hit', null);
      const held = this.held.get(sample.pointerId);
      if (held && sample.tool === 'poke') this.request(sample, 'poke', held);
    }
  }

  private requestCut({ pointerId, origin, direction }: PointerSample, stroke: number): void {
    const waiting = this.requests.filter((r) => r.purpose === 'cut');
    if (waiting.length >= MAX_WAITING_CUTS) this.requests.splice(this.requests.indexOf(waiting[0]!), 1);
    this.requests.push({ ray: { origin, direction, atRest: false, holes: true }, pointerId, purpose: 'cut', held: null, stroke });
  }

  private request(sample: PointerSample, purpose: PickRequest['purpose'], held: Held | null): void {
    const { pointerId, origin, direction } = sample;
    // A newer request replaces the waiting one, except the down of a grab, which keeps its own ray.
    this.requests = this.requests.filter((r) => r.pointerId !== pointerId || r.purpose !== purpose);
    this.requests.push({ ray: { origin, direction, atRest: purpose === 'poke' }, pointerId, purpose, held });
  }

  /** Up to `count` waiting requests, oldest first. */
  takeRequests(count: number): PickRequest[] {
    return this.requests.splice(0, count);
  }

  /** Gives back requests that found no room. */
  putBack(requests: readonly PickRequest[]): void {
    this.requests.unshift(...requests);
  }

  /** The answer to a grab or poke request. It is dropped when the pointer was let go in the meantime. */
  answer({ pointerId, purpose, held }: PickRequest, hit: FabricHit | null): void {
    if (!held || this.held.get(pointerId) !== held) return;
    if (purpose === 'grab') held.grab = hit && { vertex: hit.vertex, point: hit.vertexPosition, normal: hit.normal };
    if (purpose === 'poke') held.poke = hit && hit.rest;
  }

  /**
   * What the integrate kernel gets this frame. `seconds` of fabric time and `steps` substeps are what the frame plays:
   * the pinched vertex goes towards the pointer by an even share in each of them.
   */
  uniforms(settings: Readonly<Settings>, seconds?: number, steps = 1): ToolUniform[] {
    const tools: ToolUniform[] = [];
    for (const held of this.held.values()) {
      const { sample, facing, grab, poke } = held;
      const { tool, origin, direction, pressure } = sample;
      const strength = settings['tool.strength'] * pressure;
      const radius = settings['tool.radius'];
      if (tool === 'grab' && grab && grab !== 'pending') {
        const aimed = dragTarget(sample, grab.point, facing);
        const from = held.at ?? grab.point;
        const to = seconds === undefined ? aimed : towards(from, aimed, GRAB_SPEED * seconds);
        if (seconds !== undefined) held.at = to;
        const step = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) / Math.max(1, steps);
        const { reach, tip, guide } = tent(grab, to, radius, settings['fabric.stretch']);
        tools.push({
          kind: 'grab', centre: to, radius: reach, vector: [step, 0, 0], strength: guide, vertex: grab.vertex,
          normal: grab.normal, tip, eye: facing.map((f) => -f) as unknown as Vec3,
        });
      } else if (tool === 'poke' && poke) {
        // The ball sits in front of the surface and reaches into it by up to three quarters of its radius.
        const back = radius * (1 - 0.75 * strength);
        const centre = poke.map((p, k) => p - direction[k]! * back) as unknown as Vec3;
        tools.push({ kind: 'poke', centre, radius, vector: direction, strength, vertex: 0 });
      } else if (tool === 'blow') {
        tools.push({ kind: 'blow', centre: origin, radius, vector: direction, strength: AIR * strength, vertex: 0 });
      }
    }
    return tools.slice(0, MAX_TOOLS);
  }

  /** Seconds of fabric time that no tool has held the fabric, up to the frame that adds `seconds`. */
  freeFor(seconds: number): number {
    const holding = [...this.held.values()].some(({ sample, grab, poke }) => grab || poke || sample.tool === 'blow');
    const before = holding ? 0 : this.idle;
    this.idle = holding ? 0 : before + seconds;
    return before;
  }

  clear(): void {
    this.held.clear();
    this.requests = [];
    this.idle = NEVER_HELD;
  }
}

/**
 * The shape that a pull from `point` to `target` is guided into. The longer the pull, the farther around it the fabric
 * follows; a larger tool makes a wider and blunter tent, and stretchy fabric gives way in a smaller place. A drag into
 * the object has no tent, because the guide would take a whole patch of fabric through it.
 */
export function tent({ point, normal }: { point: Vec3; normal: Vec3 }, target: Vec3, radius: number, stretch: number) {
  const offset = target.map((t, k) => t - point[k]!);
  const pull = Math.hypot(...offset);
  const outward = pull > 1e-6 ? offset.reduce((sum, o, k) => sum + o * normal[k]!, 0) / pull : 1;
  const share = Math.min(1, Math.max(0, (outward + 0.6) / 0.6));
  return {
    reach: (0.1 + 1.25 * radius + 0.9 * pull) * (1.3 - 0.5 * stretch),
    tip: Math.min(0.16, Math.max(0.012, 0.6 * radius)),
    guide: share * share * (3 - 2 * share),
  };
}

/** `to`, or the point `most` from `from` on the way there. */
function towards(from: Vec3, to: Vec3, most: number): Vec3 {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  return length <= most ? to : from.map((f, k) => f + (to[k]! - f) * (most / length)) as unknown as Vec3;
}

/** Where the pointer ray meets the plane through `point` that faces `facing`, at most MAX_PULL from the point. */
export function dragTarget({ origin, direction }: PointerSample, point: Vec3, facing: Vec3): Vec3 {
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const along = dot(direction, facing);
  if (Math.abs(along) < 1e-6) return point;
  const t = dot([point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]], facing) / along;
  const offset = origin.map((o, k) => o + direction[k]! * t - point[k]!);
  const length = Math.hypot(...offset);
  const share = length > MAX_PULL ? MAX_PULL / length : 1;
  return point.map((p, k) => p + offset[k]! * share) as unknown as Vec3;
}
