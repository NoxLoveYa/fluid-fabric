// The scripted pointer. Every command is a pure function of the simulated time, so runs repeat.

import { add, knotCentreLine, scale, sub, normalize, TUBE_RADIUS, type Vec3 } from './geometry/knot';
import { FABRIC_OFFSET } from './geometry/fabricGrid';

export type ScriptName = 'idle' | 'pour' | 'drag' | 'g2' | 'g7' | 'rope' | 'highPour';

export interface Pour {
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** Particles per second that this pour emits. */
  readonly rate: number;
}

export interface Grab {
  /** Point on the fabric rest shape around which vertices are held. */
  readonly centre: Vec3;
  readonly offset: Vec3;
  readonly radius: number;
}

export interface Commands {
  readonly pour: Pour | null;
  readonly grab: Grab | null;
}

const { points } = knotCentreLine(512);
const fabricRadius = TUBE_RADIUS + FABRIC_OFFSET;

/** Highest point of the centre line, and the direction of the strand there. */
function strandTop(): { point: Vec3; tangent: Vec3 } {
  let best = 0;
  points.forEach((p, i) => {
    if (p[1] > points[best]![1]) best = i;
  });
  const tangent = normalize(sub(points[(best + 1) % points.length]!, points[(best + points.length - 1) % points.length]!));
  return { point: points[best]!, tangent: tangent[0] < 0 ? scale(tangent, -1) : tangent };
}

export const TOP = strandTop();
export const NOZZLE: Vec3 = add(TOP.point, [0, fabricRadius + 0.3, 0]);
export const GRAB_RADIUS = 0.12;
export const DRAG_SPEED = 3;
/** Height of the nozzle above what it pours on, for the rope of gate G5. */
export const ROPE_FALL = 0.45;

/** Point beside the stream on the upper side of the top strand. */
export const DRAG_CENTRE: Vec3 = add(add(TOP.point, scale(TOP.tangent, 0.12)), [0, fabricRadius, 0]);

/** Triangle wave through zero with the given amplitude and constant speed. */
export function triangleWave(time: number, amplitude: number, speed: number): number {
  const period = (4 * amplitude) / speed;
  const phase = (((time / period + 0.25) % 1) + 1) % 1;
  return amplitude * (1 - 4 * Math.abs(phase - 0.5));
}

/** Pulls out along `out`, then drags to and fro along `along` at the drag speed. */
function drag(time: number, centre: Vec3, out: Vec3, along: Vec3, lift: number, amplitude: number): Grab {
  const pulled = Math.min(lift, time * DRAG_SPEED);
  const sway = Math.max(0, time - lift / DRAG_SPEED);
  return { centre, radius: GRAB_RADIUS, offset: add(scale(out, pulled), scale(along, triangleWave(sway, amplitude, DRAG_SPEED))) };
}

function topPour(rate: number, sway = 0): Pour {
  return { origin: add(NOZZLE, scale(TOP.tangent, sway)), direction: [0, -1, 0], rate };
}

/** Places for the drags of the 60 second run: the top strand and the two outer strands that face the camera. */
function dragSites(): { centre: Vec3; out: Vec3; along: Vec3 }[] {
  const front = [0.1, 0.45, 0.8].map((share) => {
    const i = Math.floor(share * points.length);
    let best = i;
    for (let k = -40; k <= 40; k++) {
      const j = (i + k + points.length) % points.length;
      if (points[j]![2] > points[best]![2]) best = j;
    }
    const along = normalize(sub(points[(best + 1) % points.length]!, points[(best + points.length - 1) % points.length]!));
    return { centre: add(points[best]!, [0, 0, fabricRadius]) as Vec3, out: [0, 0, 1] as Vec3, along };
  });
  return [{ centre: DRAG_CENTRE, out: [0, 1, 0], along: TOP.tangent }, ...front];
}

const sites = dragSites();

export function commandsAt(script: ScriptName, time: number): Commands {
  switch (script) {
    case 'idle':
      return { pour: null, grab: null };
    case 'pour':
      return { pour: topPour(2000), grab: null };
    case 'highPour':
      return { pour: { origin: add(TOP.point, [0, fabricRadius + ROPE_FALL, 0]), direction: [0, -1, 0], rate: 2000 }, grab: null };
    // The falling rope of gate G5, onto the flat patch.
    case 'rope':
      return { pour: { origin: [0, ROPE_FALL, 0], direction: [0, -1, 0], rate: 2000 }, grab: null };
    case 'drag':
      return { pour: topPour(2000), grab: drag(time, DRAG_CENTRE, [0, 1, 0], TOP.tangent, 0.25, 0.2) };
    case 'g2':
      return { pour: topPour(2000), grab: drag(time, DRAG_CENTRE, [0, 1, 0], TOP.tangent, 0.25, 0.25) };
    case 'g7': {
      // Eight second cycles: one second of rest, five of dragging, two after the release.
      const cycle = Math.floor(time / 8);
      const inCycle = time - cycle * 8;
      const site = sites[cycle % sites.length]!;
      const held = inCycle >= 1 && inCycle < 6;
      return {
        pour: topPour(1000, 0.12 * Math.sin(time * 0.7)),
        grab: held ? drag(inCycle - 1, site.centre, site.out, site.along, 0.3, 0.2) : null,
      };
    }
  }
}
