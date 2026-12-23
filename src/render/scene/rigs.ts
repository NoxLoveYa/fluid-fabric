// The six environments as data. All colours are linear light, and may be brighter than 1.
//
// Directions are in degrees. Azimuth 0 points to the front, where the camera starts, 90 to the right and 180 to the back.
// Elevation 90 is straight up.

import type { Settings } from '../../contracts/settings';

export type EnvironmentName = Settings['light.environment'];
export type Rgb = readonly [number, number, number];

export interface Panel {
  readonly azimuth: number;
  readonly elevation: number;
  /** Width and height as angles seen from the object, below 150. */
  readonly size: readonly [number, number];
  readonly color: Rgb;
  /** Colour of the lower edge, when the panel is not even. */
  readonly foot?: Rgb;
  /** 0 is a hard edge, 1 fades from the middle on. */
  readonly soft: number;
  /** 0 is a rectangle, 1 an ellipse. */
  readonly round?: number;
  /** Window panes across and down, with dark bars between them. */
  readonly panes?: readonly [number, number];
  /** Degrees around the line to the object. */
  readonly roll?: number;
}

/** A soft patch of light on the backdrop. */
export interface Glow {
  readonly azimuth: number;
  readonly elevation: number;
  /** Angle at which it has faded to about a third. */
  readonly spread: number;
  readonly color: Rgb;
}

export interface Rig {
  readonly dome: { readonly top: Rgb; readonly horizon: Rgb; readonly bottom: Rgb };
  readonly panels: readonly Panel[];
  readonly key: {
    readonly azimuth: number;
    readonly elevation: number;
    readonly color: Rgb;
    /** Penumbra width per unit of distance from what casts the shadow. */
    readonly softness: number;
  };
  /** Light on the backdrop: everywhere, in a pool behind the object, and in two glows. */
  readonly backdrop: { readonly fill: Rgb; readonly pool: Rgb; readonly glows: readonly [Glow, Glow] };
}

const gray = (value: number): Rgb => [value, value, value];
const times = (color: Rgb, power: number): Rgb => [color[0] * power, color[1] * power, color[2] * power];
const NO_GLOW: Glow = { azimuth: 180, elevation: 0, spread: 30, color: gray(0) };

/** A row of small lights at the horizon, as a city far away. */
const cityLights: readonly Panel[] = Array.from({ length: 22 }, (_, i) => {
  const step = (i * 0.618034) % 1;
  const warm = i % 3 !== 0;
  return {
    azimuth: i * (360 / 22) + step * 9, elevation: 1 + step * 13, size: [1.6 + step * 2.4, 1.6 + step * 2.4],
    color: times(warm ? [1, 0.52, 0.2] : [0.35, 0.65, 1], 5 + 9 * ((i * 0.381966) % 1)), soft: 0.25, round: 1,
  };
});

export const RIGS: Readonly<Record<EnvironmentName, Rig>> = {
  // A photo studio: one large warm softbox, a long overhead strip, and two narrow strips that draw the edges.
  studio: {
    dome: { top: gray(0.02), horizon: [0.05, 0.05, 0.055], bottom: [0.16, 0.15, 0.145] },
    panels: [
      { azimuth: -58, elevation: 30, size: [36, 60], color: times([1, 0.95, 0.88], 9), foot: times([1, 0.93, 0.84], 4), soft: 0.14 },
      { azimuth: 176, elevation: 68, size: [116, 13], color: times([0.94, 0.97, 1], 13), soft: 0.2 },
      { azimuth: 98, elevation: 16, size: [9, 96], color: times([0.88, 0.94, 1], 17), soft: 0.2 },
      { azimuth: -142, elevation: 16, size: [9, 88], color: times([0.92, 0.96, 1], 15), soft: 0.2 },
      { azimuth: 30, elevation: 6, size: [5, 70], color: times([1, 0.98, 0.95], 3.4), soft: 0.4 },
    ],
    key: { azimuth: -50, elevation: 46, color: times([1, 0.945, 0.87], 0.95), softness: 0.2 },
    backdrop: { fill: gray(0.2), pool: [0.42, 0.41, 0.405], glows: [NO_GLOW, NO_GLOW] },
  },

  // A tent of white cloth: light from everywhere, with two thin black flags that give a white object its outline.
  softbox: {
    dome: { top: [1.5, 1.55, 1.62], horizon: [0.95, 0.96, 1], bottom: [1.02, 0.86, 0.76] },
    panels: [
      { azimuth: 0, elevation: 88, size: [105, 105], color: times([0.97, 0.99, 1], 2.9), soft: 0.55, round: 0.4 },
      { azimuth: 84, elevation: 8, size: [17, 120], color: gray(0.02), soft: 0.3 },
      { azimuth: -84, elevation: 8, size: [17, 120], color: gray(0.02), soft: 0.3 },
      { azimuth: 180, elevation: 12, size: [70, 60], color: [1.5, 1.42, 1.4], soft: 0.6 },
      { azimuth: 12, elevation: -34, size: [90, 34], color: [1.5, 1.05, 0.86], soft: 0.9 },
    ],
    key: { azimuth: -18, elevation: 72, color: times([1, 0.985, 0.96], 0.55), softness: 0.42 },
    backdrop: {
      fill: [0.74, 0.75, 0.78], pool: gray(0.2),
      glows: [{ azimuth: 190, elevation: -50, spread: 40, color: [0.16, 0.07, 0.03] }, NO_GLOW],
    },
  },

  // A dark room with a magenta tube on one side and a cyan one on the other.
  neon: {
    dome: { top: [0.012, 0.008, 0.035], horizon: [0.03, 0.014, 0.07], bottom: [0.02, 0.008, 0.045] },
    panels: [
      { azimuth: -72, elevation: 10, size: [4.5, 118], color: times([1, 0.05, 0.42], 60), soft: 0.35, round: 0.2, roll: 9 },
      { azimuth: -76, elevation: 10, size: [54, 110], color: times([1, 0.06, 0.42], 1.7), soft: 1 },
      { azimuth: 82, elevation: 12, size: [4.5, 118], color: times([0.02, 0.62, 1], 56), soft: 0.35, round: 0.2, roll: -9 },
      { azimuth: 86, elevation: 10, size: [54, 110], color: times([0.03, 0.45, 1], 1.8), soft: 1 },
      { azimuth: 176, elevation: 56, size: [104, 3.2], color: times([0.46, 0.14, 1], 46), soft: 0.35, round: 0.2 },
      { azimuth: 6, elevation: 52, size: [58, 2.4], color: times([1, 0.55, 0.32], 16), soft: 0.35, round: 0.2 },
    ],
    key: { azimuth: -58, elevation: 36, color: times([1, 0.2, 0.5], 1.15), softness: 0.16 },
    backdrop: {
      fill: [0.035, 0.018, 0.075], pool: [0.05, 0.02, 0.12],
      glows: [
        { azimuth: 226, elevation: 2, spread: 27, color: [0.72, 0.03, 0.3] },
        { azimuth: 160, elevation: 6, spread: 27, color: [0.02, 0.24, 0.62] },
      ],
    },
  },

  // The last sun, low from the left, under a sky that is already blue on the other side.
  sunset: {
    dome: { top: [0.07, 0.1, 0.3], horizon: [0.95, 0.36, 0.2], bottom: [0.2, 0.085, 0.07] },
    panels: [
      { azimuth: -74, elevation: 9, size: [150, 34], color: times([1, 0.36, 0.1], 3.6), soft: 1 },
      { azimuth: -70, elevation: 15, size: [17, 17], color: times([1, 0.6, 0.26], 62), soft: 0.12, round: 1 },
      { azimuth: 112, elevation: 34, size: [110, 70], color: times([0.3, 0.38, 1], 1.15), soft: 0.9 },
      { azimuth: 168, elevation: 26, size: [120, 5], color: times([1, 0.34, 0.3], 5), soft: 0.8 },
      { azimuth: 150, elevation: 36, size: [90, 3.4], color: times([1, 0.45, 0.42], 3.4), soft: 0.8 },
    ],
    key: { azimuth: -66, elevation: 21, color: times([1, 0.5, 0.2], 2.1), softness: 0.05 },
    backdrop: {
      fill: [0.17, 0.12, 0.22], pool: [0.12, 0.05, 0.05],
      glows: [
        { azimuth: 228, elevation: -2, spread: 40, color: [0.95, 0.36, 0.12] },
        { azimuth: 176, elevation: -14, spread: 32, color: [0.34, 0.1, 0.1] },
      ],
    },
  },

  // A museum room by day: a skylight with bars, a row of spotlights, and one hard spot from above.
  gallery: {
    dome: { top: [0.2, 0.215, 0.215], horizon: [0.3, 0.31, 0.3], bottom: [0.16, 0.155, 0.14] },
    panels: [
      {
        azimuth: 178, elevation: 64, size: [104, 62], color: times([0.86, 0.95, 1], 10), foot: times([0.86, 0.95, 1], 6),
        soft: 0.02, panes: [5, 3],
      },
      ...[-60, -36, -12, 12, 36, 60].map((azimuth): Panel => (
        { azimuth, elevation: 47, size: [4.4, 4.4], color: times([1, 0.9, 0.74], 85), soft: 0.2, round: 1 }
      )),
      { azimuth: 96, elevation: 10, size: [44, 66], color: times([0.92, 1, 0.97], 1.9), soft: 0.08 },
      { azimuth: -104, elevation: 6, size: [40, 50], color: gray(0.03), soft: 0.1 },
    ],
    key: { azimuth: 30, elevation: 63, color: times([1, 0.95, 0.86], 1.75), softness: 0.028 },
    backdrop: {
      fill: [0.17, 0.185, 0.185], pool: [0.26, 0.25, 0.225],
      glows: [{ azimuth: 190, elevation: 26, spread: 22, color: [0.1, 0.115, 0.115] }, NO_GLOW],
    },
  },

  // Moonlight from behind on the right, one warm lamp low on the left, and a city far away.
  night: {
    dome: { top: [0.006, 0.012, 0.035], horizon: [0.014, 0.024, 0.06], bottom: [0.006, 0.008, 0.016] },
    panels: [
      { azimuth: 118, elevation: 34, size: [30, 62], color: times([0.34, 0.56, 1], 6), foot: times([0.3, 0.5, 1], 1.5), soft: 0.35 },
      { azimuth: 128, elevation: 52, size: [12, 12], color: times([0.75, 0.87, 1], 70), soft: 0.12, round: 1 },
      { azimuth: -150, elevation: 40, size: [16, 80], color: times([0.3, 0.5, 1], 2.4), soft: 0.6 },
      { azimuth: -62, elevation: -4, size: [24, 30], color: times([1, 0.5, 0.17], 9), soft: 0.6, round: 0.8 },
      ...cityLights,
    ],
    key: { azimuth: 116, elevation: 42, color: times([0.48, 0.67, 1], 1.35), softness: 0.07 },
    backdrop: {
      fill: [0.012, 0.02, 0.05], pool: [0.02, 0.04, 0.1],
      glows: [
        { azimuth: 240, elevation: -26, spread: 26, color: [0.2, 0.075, 0.018] },
        { azimuth: 168, elevation: 24, spread: 30, color: [0.02, 0.05, 0.13] },
      ],
    },
  },
};

/** Unit vector for an azimuth and an elevation in degrees. */
export function directionOf(azimuth: number, elevation: number): [number, number, number] {
  const [a, e] = [(azimuth * Math.PI) / 180, (elevation * Math.PI) / 180];
  return [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
}
