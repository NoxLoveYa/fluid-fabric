// Where the pour lands on the built-in objects: the flight of the stream, integrated as the simulation does it, from
// the nozzle that findNozzle gives for the places that the default camera sees. The console gets the shares and the
// time that one search takes.

import { describe, expect, it } from 'vitest';
import { TIER_SPECS } from '../../../src/contracts/quality';
import type { PointerSample, Vec3 } from '../../../src/contracts/simulation';
import { buildObject } from '../../../src/geometry';
import { buildDistanceField, sampleField, type DistanceField } from '../../../src/geometry/distanceField';
import { raycastField } from '../../../src/sim/fabric/pointerHit';
import { findNozzle, PourAim, type Place, type Pour } from '../../../src/sim/fluid/nozzle';

const { particleSpacing: SPACING, sdfResolution } = TIER_SPECS.high;
const POUR: Pour = { down: [0, -1, 0], gravity: 9.8, height: 0.45, speed: 1.2, radius: 0.02 };
const OBJECTS = [
  'knot', 'sphere', 'vase', 'balloonDog', 'statue', 'dragon', 'koi', 'crystals', 'seashell', 'teapot', 'star',
] as const;
/** The default camera of the stage: its place, what it looks at, and its opening. */
const EYE: Vec3 = [0.7, 0.9, 2.9];
const FOV = (40 * Math.PI) / 180;
const ASPECT = 16 / 9;

const unit = (v: Vec3) => v.map((c) => c / Math.hypot(...v)) as unknown as Vec3;
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const apart = (a: Vec3, b: Vec3) => Math.hypot(...a.map((c, k) => c - b[k]!));
const FORWARD = unit(EYE.map((e) => -e) as unknown as Vec3);
const RIGHT = unit(cross(FORWARD, [0, 1, 0]));
const UP = cross(RIGHT, FORWARD);

/** The pointer at a place of the screen, both coordinates from -1 to 1. */
function pointer(x: number, y: number): PointerSample {
  const tall = Math.tan(FOV / 2);
  const direction = unit(FORWARD.map((f, k) => f + RIGHT[k]! * x * tall * ASPECT + UP[k]! * y * tall) as unknown as Vec3);
  return { pointerId: 1, phase: 'down', tool: 'pour', origin: EYE, direction, pressure: 1 };
}

/** The place on the object under a pointer, or null. */
function pointedBy(field: DistanceField, { origin, direction }: PointerSample): Vec3 | null {
  const t = raycastField(field, origin, direction);
  return t === null ? null : origin.map((o, k) => o + direction[k]! * t) as unknown as Vec3;
}

/** Whether the camera sees a point: the object is not in front of it. */
function seen(field: DistanceField, p: Vec3): boolean {
  const hit = raycastField(field, EYE, unit(p.map((c, k) => c - EYE[k]!) as unknown as Vec3));
  return hit === null || hit > apart(p, EYE) - 0.02;
}

/** The place where the flight first touches the object, and how long its visible part before that is. */
function fly(field: DistanceField, { position, direction, speed }: Place, pour: Pour) {
  const dt = 1 / 240;
  let p = position;
  let v = direction.map((d) => d * speed) as unknown as Vec3;
  let visible = 0;
  for (let step = 0; step < 480; step++) {
    if (sampleField(field, ...p) < 0.5 * SPACING) return { contact: p, visible };
    v = v.map((c, k) => c + pour.down[k]! * pour.gravity * dt) as unknown as Vec3;
    if (step % 4 === 0 && seen(field, p)) visible += 4 * Math.hypot(...v) * dt;
    p = p.map((c, k) => c + v[k]! * dt) as unknown as Vec3;
  }
  return { contact: null, visible };
}

const fields = new Map<string, Promise<DistanceField>>();
const fieldOf = (kind: (typeof OBJECTS)[number]) => {
  const made = fields.get(kind) ?? buildObject({ kind }).then((mesh) => buildDistanceField(mesh, sdfResolution));
  fields.set(kind, made);
  return made;
};

/** Every place of a grid over the screen at which the pointer meets the object. */
function measure(field: DistanceField, pour: Pour) {
  let places = 0;
  let landed = 0;
  let falls = 0;
  const times: number[] = [];
  for (let i = 0; i < 40; i++) {
    for (let j = 0; j < 24; j++) {
      const sample = pointer(((i + 0.5) / 40) * 1.4 - 0.7, ((j + 0.5) / 24) * 1.8 - 0.9);
      const pointed = pointedBy(field, sample);
      if (!pointed) continue;
      places++;
      const from = performance.now();
      const nozzle = findNozzle(field, sample, pour);
      times.push(performance.now() - from);
      const { contact, visible } = fly(field, nozzle, pour);
      if (contact && apart(contact, pointed) <= 0.08) landed++;
      if (visible >= 0.3) falls++;
    }
  }
  times.sort((a, b) => a - b);
  const msOfSearch = { mean: times.reduce((a, b) => a + b, 0) / places, p99: times[Math.floor(0.99 * places)] };
  return { places, landed: landed / places, falls: falls / places, msOfSearch };
}

describe.each(OBJECTS)('a pour onto the %s', (kind) => {
  it('lands where the pointer is, after a fall that can be seen', { timeout: 120_000 }, async () => {
    const result = measure(await fieldOf(kind), POUR);
    console.log(kind, JSON.stringify(result));
    expect(result.places).toBeGreaterThanOrEqual(100);
    expect(result.landed).toBeGreaterThanOrEqual(0.95);
    expect(result.falls).toBeGreaterThanOrEqual(0.8);
  });

  it('still lands there under a tilted gravity', { timeout: 120_000 }, async () => {
    const result = measure(await fieldOf(kind), { ...POUR, down: unit([0.5, -0.87, 0]) });
    console.log(kind, 'tilted', JSON.stringify(result));
    expect(result.landed).toBeGreaterThanOrEqual(0.95);
    expect(result.falls).toBeGreaterThanOrEqual(0.8);
  });
});

describe('a slow drag', () => {
  /** Rows across the screen at 0.3 half screens a second: the frames in which the nozzle moved against the pointed place. */
  async function drag(kind: (typeof OBJECTS)[number]) {
    const field = await fieldOf(kind);
    const moves: number[] = [];
    for (const y of [-0.5, -0.25, 0, 0.25, 0.5]) {
      const aim = new PourAim();
      let before: { offset: Vec3; pointed: Vec3 } | null = null;
      for (let x = -0.6; x <= 0.6; x += 0.005) {
        const sample = pointer(x, y);
        const { position } = aim.follow(field, sample, POUR, 1 / 60);
        const pointed = pointedBy(field, sample);
        if (!pointed) {
          before = null;
          continue;
        }
        const offset = position.map((p, k) => p - pointed[k]!) as unknown as Vec3;
        // Frames in which the pointer stays on one part of the object.
        if (before && apart(pointed, before.pointed) < 0.03) moves.push(apart(offset, before.offset));
        before = { offset, pointed };
      }
    }
    moves.sort((a, b) => a - b);
    return {
      frames: moves.length, p95: moves[Math.floor(0.95 * moves.length)]!, largest: moves.at(-1)!,
      jumps: moves.filter((m) => m > 0.2).length / moves.length,
    };
  }

  it.each(OBJECTS)('moves the nozzle smoothly over the %s', { timeout: 120_000 }, async (kind) => {
    const result = await drag(kind);
    console.log(kind, 'drag', JSON.stringify(result));
    expect(result.frames).toBeGreaterThan(200);
    expect(result.p95).toBeLessThan(0.1);
    // A jump is left only where the way between two arcs leads through the object.
    expect(result.jumps).toBeLessThan(0.03);
  });
});
