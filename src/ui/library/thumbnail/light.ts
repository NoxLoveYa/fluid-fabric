// The six environments as a picture needs them: what a mirror sees in each direction, and the colour of the lamp.

import type { Settings } from '../../../contracts/settings';

export type Rgb = [number, number, number];
interface Lamp {
  /** Direction toward the lamp, and the cosine at its border. */
  readonly at: readonly [number, number, number];
  readonly border: number;
  readonly colour: Rgb;
}
interface Room {
  readonly above: Rgb;
  readonly level: Rgb;
  readonly below: Rgb;
  /** What this light leaves of the colours of the wall. */
  readonly wall: Rgb;
  /** The first one is the key light. */
  readonly lamps: readonly Lamp[];
}

const lamp = (x: number, y: number, z: number, border: number, colour: Rgb): Lamp => {
  const length = Math.hypot(x, y, z);
  return { at: [x / length, y / length, z / length], border, colour };
};
export const ROOMS: Readonly<Record<Settings['light.environment'], Room>> = {
  studio: {
    above: [0.75, 0.76, 0.8], level: [0.42, 0.42, 0.44], below: [0.2, 0.19, 0.19], wall: [1, 1, 1],
    lamps: [lamp(-0.55, 0.75, 0.6, 0.93, [3, 2.95, 2.85]), lamp(0.95, 0.25, 0.25, 0.95, [1.5, 1.6, 1.8])],
  },
  softbox: {
    above: [0.62, 0.62, 0.64], level: [0.3, 0.3, 0.32], below: [0.12, 0.12, 0.13], wall: [1, 1, 1],
    lamps: [lamp(-0.35, 0.85, 0.6, 0.86, [2.4, 2.4, 2.4]), lamp(0.9, 0.1, 0.5, 0.97, [1.2, 1.2, 1.25])],
  },
  neon: {
    above: [0.12, 0.08, 0.2], level: [0.1, 0.08, 0.16], below: [0.06, 0.04, 0.1], wall: [0.35, 0.22, 0.6],
    lamps: [lamp(-0.85, 0.35, 0.5, 0.92, [3.2, 0.5, 1.7]), lamp(0.9, 0.3, 0.35, 0.92, [0.3, 2.2, 2.7])],
  },
  sunset: {
    above: [0.34, 0.36, 0.52], level: [0.95, 0.55, 0.3], below: [0.2, 0.11, 0.08], wall: [1, 0.68, 0.45],
    lamps: [lamp(-0.8, 0.4, 0.5, 0.96, [4, 2.3, 1.1]), lamp(0.9, 0.35, -0.1, 0.92, [1.1, 0.6, 0.6])],
  },
  gallery: {
    above: [0.8, 0.79, 0.76], level: [0.52, 0.51, 0.49], below: [0.3, 0.29, 0.27], wall: [1, 1, 1],
    lamps: [lamp(-0.75, 0.55, 0.45, 0.93, [2.7, 2.65, 2.55]), lamp(-0.2, 0.95, 0.3, 0.97, [1.8, 1.8, 1.75])],
  },
  night: {
    above: [0.09, 0.12, 0.2], level: [0.05, 0.07, 0.12], below: [0.02, 0.025, 0.04], wall: [0.25, 0.42, 0.85],
    lamps: [lamp(-0.5, 0.75, 0.5, 0.95, [2.9, 3.1, 3.6]), lamp(0.95, 0.15, 0.1, 0.95, [0.9, 1.3, 2.2])],
  },
};

/** What a surface of this roughness mirrors from the direction (x, y, z), added to `out` with `weight`. */
export function mirror(room: Room, x: number, y: number, z: number, roughness: number, weight: number, out: Rgb): void {
  const up = Math.min(1, Math.max(0, y * (1.6 - roughness)));
  const down = Math.min(1, Math.max(0, -y * (1.6 - roughness)));
  const soft = 0.015 + 0.55 * roughness * roughness;
  for (let c = 0; c < 3; c++) {
    let value = room.level[c]! * (1 - up - down) + room.above[c]! * up + room.below[c]! * down;
    for (const { at, border, colour } of room.lamps) {
      const facing = (at[0] * x + at[1] * y + at[2] * z - border) / soft + 0.5;
      if (facing <= 0) continue;
      const t = Math.min(1, facing);
      // A rough surface spreads the same light over a larger part.
      value += (colour[c]! * t * t * (3 - 2 * t)) / (1 + 9 * roughness * roughness);
    }
    out[c]! += value * weight;
  }
}
