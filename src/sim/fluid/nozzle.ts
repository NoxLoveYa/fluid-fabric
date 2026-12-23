// Where the pour comes out, from the pointer ray and the object. No GPU here.

import type { PointerSample, Vec3 } from '../../contracts/simulation';
import { sampleField, type DistanceField } from '../../geometry/distanceField';
import { raycastField } from '../fabric/pointerHit';
import { arcTo, isFree, secondsFor, type Arc } from './arc';

/** A pointer on a place that no arc reaches pours from this far in front of it, along the ray. */
const STAND_OFF = 0.05;
export const NO_ARC = -1;
/** The places on the ray that are tried, on each side of the one nearest to the middle of the scene. */
const TRIES = 20;
const STEP = 0.06;
/** A fall this close to the wanted height is good enough. */
const GOOD_ENOUGH = 0.2;
/** Room between the middle of the stream and the object, beyond the radius of the stream. */
const ROOM = 0.004;
/** Fastest arrival, below the speed at which the solver clamps a particle. */
const FASTEST = 3.5;
/** Seconds after which about two thirds of a change from one arc to another are done. */
const GLIDE = 0.08;
/** A nozzle this close to where it is bound is there. */
const ARRIVING = 0.02;

export interface Place {
  readonly position: Vec3;
  /** Unit vector along which the stream leaves. */
  readonly direction: Vec3;
  readonly speed: number;
}

/** The settings and the gravity that shape the fall. */
export interface Pour {
  /** Unit vector of gravity. */
  readonly down: Vec3;
  readonly gravity: number;
  readonly height: number;
  readonly speed: number;
  readonly radius: number;
}

export interface Found extends Place {
  /** The place that the nozzle moves with: the pointed one, or one on the ray beside the object. */
  readonly anchor: Vec3;
  readonly onObject: boolean;
  /** The arc that the stream takes, or null beside the object, where it falls straight. */
  readonly arc: Shape | null;
}

/** An arc to the anchor: the numbers that arcTo takes. */
export interface Shape {
  /** Which of the candidates, or NO_ARC. */
  readonly index: number;
  readonly height: number;
  readonly speed: number;
  readonly angle: number;
  readonly side: Vec3;
}

// The arcs that are tried, the best first: a clean landing before a grazing one, the full height before a shorter one,
// the set speed before a faster one, and as close to a straight fall as possible.
/** Least share of the arrival speed that points into the surface. */
const LANDINGS = [0.25, 0.02];
const HEIGHTS = [1, 0.7, 0.45, 0.25];
const SPEEDS = [1, 1.6, 2.4];
const ANGLES = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 105].map((degrees) => (degrees * Math.PI) / 180);
/** From where a slanted stream comes: the camera, the way the surface faces, and either side of the camera. */
const SIDES = 4;

interface Candidate {
  readonly lands: number;
  readonly height: number;
  readonly speed: number;
  readonly angle: number;
  readonly side: number;
}

const CANDIDATES: readonly Candidate[] = LANDINGS.flatMap((lands) => HEIGHTS.flatMap((height) =>
  SPEEDS.flatMap((speed) => ANGLES.flatMap((angle) => {
    // A straight fall is the same from every side and, with one speed, at once.
    if (angle === 0 && speed > 1) return [];
    return Array.from({ length: angle === 0 ? 1 : SIDES }, (_, side) => ({ lands, height, speed, angle, side }));
  }))));

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The part of a vector across `down`, of unit length, or null when it runs along it. */
function level(v: Vec3, down: Vec3): Vec3 | null {
  const along = dot(v, down);
  const flat = v.map((c, k) => c - down[k]! * along) as unknown as Vec3;
  const length = Math.hypot(...flat);
  return length > 0.1 ? flat.map((c) => c / length) as unknown as Vec3 : null;
}

/** The directions across gravity from which a slanted stream may come. */
function sidesOf(view: Vec3, normal: Vec3, down: Vec3): Vec3[] {
  const flat = level(normal, down);
  const spare: Vec3 = Math.abs(down[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1];
  const front = level(view.map((v) => -v) as unknown as Vec3, down) ?? flat ?? level(spare, down)!;
  const [x, y, z] = down;
  const right: Vec3 = [y * front[2] - z * front[1], z * front[0] - x * front[2], x * front[1] - y * front[0]];
  const turned = (sign: number) => front.map((f, k) => (f + sign * right[k]!) * Math.SQRT1_2) as unknown as Vec3;
  return [front, flat ?? front, turned(1), turned(-1)];
}

/** The arc to a place on the object with the given normal: the one that was chosen before, or a better one. */
function findArc(
  field: DistanceField, target: Vec3, normal: Vec3, view: Vec3, pour: Pour, previous: number | null,
): { arc: Arc; shape: Shape } | null {
  const { down, gravity } = pour;
  const sides = sidesOf(view, normal, down);
  const under = dot(down, normal);
  const facing = sides.map((side) => dot(side, normal));
  /** Candidates of the first landing whose flight is in the way: the second one has the same flights. */
  const blocked = new Set<number>();
  /** The arc of a candidate, if it lands on the place with room to spare. */
  const tried = (index: number, spare: number): { arc: Arc; shape: Shape } | null => {
    const flight = index % (CANDIDATES.length / LANDINGS.length);
    if (blocked.has(flight)) return null;
    const candidate = CANDIDATES[index]!;
    const height = pour.height * candidate.height;
    // A faster start only as far as the arrival stays below the clamp of the solver.
    const limit = Math.sqrt(Math.max(FASTEST * FASTEST - 2 * gravity * height, pour.speed * pour.speed));
    const speed = Math.min(pour.speed * candidate.speed, limit);
    // How it arrives, from plain numbers, before anything is built: most candidates end here.
    const across = speed * Math.sin(candidate.angle);
    const falling = speed * Math.cos(candidate.angle);
    const seconds = secondsFor(height, gravity, falling);
    const sinking = falling + gravity * seconds;
    const into = facing[candidate.side]! * across - under * sinking;
    if (!(seconds > 0) || into < candidate.lands * spare * Math.hypot(sinking, across)) return null;
    const side = sides[candidate.side]!;
    const arc = arcTo(target, down, gravity, side, height, speed, candidate.angle)!;
    if (!isFree(field, arc, target, (pour.radius + ROOM) * spare)) {
      if (spare === 1) blocked.add(flight);
      return null;
    }
    return { arc, shape: { index, height, speed, angle: candidate.angle, side } };
  };

  const before = previous === null || previous === NO_ARC ? null : tried(previous, 1);
  // Only an arc with room to spare takes over from the one before, so that two arcs do not take turns.
  const end = before ? previous! : CANDIDATES.length;
  for (let index = 0; index < end; index++) {
    const found = tried(index, before ? 1.3 : 1);
    if (found) return found;
  }
  return before;
}

/** Just in front of the place, with the stream aimed along the ray, as far as a flight can be. */
function alongRay(target: Vec3, view: Vec3, pour: Pour): { arc: Arc; shape: Shape } {
  const { down, gravity, speed } = pour;
  const falling = dot(view, down);
  const side = sidesOf(view, view, down)[0]!;
  const height = Math.max(STAND_OFF * falling, 0.1 * STAND_OFF);
  const angle = Math.acos(Math.min(1, Math.max(0, falling)));
  const arc = arcTo(target, down, gravity, side, height, speed, angle)
    ?? arcTo(target, down, gravity, side, height, speed, 0)!;
  return { arc, shape: { index: NO_ARC, height, speed, angle, side } };
}

/** The start of an arc as the nozzle pours it. */
function placeOf({ start, velocity }: Arc): Place {
  const speed = Math.hypot(...velocity);
  return { position: start, direction: velocity.map((v) => v / speed) as unknown as Vec3, speed };
}
/**
 * Beside the object, the point on the pointer ray from which a fall along `down` meets the object about `height` below:
 * the middle of the nearest stretch of the ray that does, because the far side of the object is out of sight. On the
 * object, the start of an arc that lands on the pointed place, or, where the object is in the way of every arc, a point
 * just in front of the place with the stream aimed along the ray.
 */
export function findNozzle(
  field: DistanceField, { origin, direction }: PointerSample, pour: Pour, previous: number | null = null,
): Found {
  const along = (t: number) => origin.map((o, k) => o + direction[k]! * t) as unknown as Vec3;
  const { down, height, speed } = pour;
  const hit = raycastField(field, origin, direction);
  if (hit !== null) {
    const target = along(hit);
    const gradient = [0, 1, 2].map((channel) => sampleField(field, ...target, channel));
    const length = Math.hypot(...gradient) || 1;
    const normal = gradient.map((g) => g / length) as unknown as Vec3;
    const found = findArc(field, target, normal, direction, pour, previous) ?? alongRay(target, direction, pour);
    return { ...placeOf(found.arc), anchor: target, onObject: true, arc: found.shape };
  }
  const middle = Math.max(0, -dot(origin, direction));
  let best = middle;
  let error = Infinity;
  let first: number | null = null;
  let last = 0;
  for (let i = -TRIES; i <= TRIES; i++) {
    const t = middle + i * STEP;
    if (t < 0) continue;
    const drop = raycastField(field, along(t), down);
    const miss = drop === null ? Infinity : Math.abs(drop - height);
    if (miss <= GOOD_ENOUGH) {
      first ??= t;
      last = t;
    } else if (first !== null) {
      break;
    }
    if (miss < error) {
      error = miss;
      best = t;
    }
  }
  const position = along(first === null ? best : (first + last) / 2);
  return { position, direction: down, speed, anchor: along(middle), onObject: false, arc: null };
}

/** A share of the way from one arc to another: every arc in between lands on the target too, if nothing is in its way. */
function between(from: Shape, to: Shape, share: number): Shape {
  const mix = (a: number, b: number) => a + (b - a) * share;
  const side = from.side.map((s, k) => mix(s, to.side[k]!)) as unknown as Vec3;
  const length = Math.hypot(...side);
  return {
    index: to.index, height: mix(from.height, to.height), speed: mix(from.speed, to.speed),
    angle: mix(from.angle, to.angle), side: length > 0.1 ? side.map((s) => s / length) as unknown as Vec3 : to.side,
  };
}

/**
 * The nozzle of a held pointer, frame by frame. It moves with the pointed place at once, and glides where the way of
 * pouring changes: from one arc to another, or from beside the object onto it.
 */
export class PourAim {
  private last: {
    field: DistanceField; asked: string; found: Found; shape: Shape | null; position: Vec3; velocity: Vec3;
  } | null = null;

  /** The pointer is up. */
  reset(): void {
    this.last = null;
  }

  follow(field: DistanceField, sample: PointerSample, pour: Pour, seconds: number): Place {
    const { last } = this;
    // A pointer that is held still asks the same again, and gets the same answer without a new search.
    const asked = [sample.origin, sample.direction, pour.down, pour.gravity, pour.height, pour.speed, pour.radius].join();
    const found = last?.field === field && last.asked === asked
      ? last.found : findNozzle(field, sample, pour, last?.found.arc?.index);
    const share = last ? 1 - Math.exp(-seconds / GLIDE) : 1;
    let shape = found.arc;
    let place: Place = found;
    const glides = !!(last?.shape && shape);
    if (last?.shape && shape) {
      shape = between(last.shape, shape, share);
      const arc = arcTo(found.anchor, pour.down, pour.gravity, shape.side, shape.height, shape.speed, shape.angle);
      if (arc) place = placeOf(arc);
    }
    let position = place.position;
    let velocity = place.direction.map((d) => d * place.speed) as unknown as Vec3;
    if (last && !glides) {
      // Seen from the place that it moves with, or from its own place where the kind of place has changed.
      const anchor = last.found.onObject === found.onObject ? last.found.anchor : found.anchor;
      position = position.map((p, k) => {
        const before = last.position[k]! - anchor[k]!;
        return found.anchor[k]! + before + (p - found.anchor[k]! - before) * share;
      }) as unknown as Vec3;
      velocity = velocity.map((v, k) => last.velocity[k]! + (v - last.velocity[k]!) * share) as unknown as Vec3;
      // Until it has arrived, the nozzle is on no arc.
      if (Math.hypot(...position.map((p, k) => p - found.position[k]!)) > ARRIVING) shape = null;
    }
    // A nozzle on its way must not pass through the object: then it goes straight to where it is bound.
    if (last && sampleField(field, ...position) < Math.min(pour.radius, sampleField(field, ...found.position))) {
      position = found.position;
      velocity = found.direction.map((d) => d * found.speed) as unknown as Vec3;
      shape = found.arc;
    }
    this.last = { field, asked, found, shape, position, velocity };
    const speed = Math.hypot(...velocity) || pour.speed;
    return { position, direction: velocity.map((v) => v / speed) as unknown as Vec3, speed };
  }
}