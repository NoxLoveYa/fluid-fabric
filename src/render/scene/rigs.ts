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
    /** Lets the light in through a row of windows. Lengths in units of the scene. */
    readonly windows?: { readonly opening: number; readonly distance: number; readonly panes: readonly [number, number] };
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
  // A photo studio: one large warm softbox, a long overhead strip, and narrow strips that draw the edges.
  studio: {
    dome: { top: gray(0.02), horizon: [0.045, 0.045, 0.05], bottom: [0.13, 0.12, 0.115] },
    panels: [
      { azimuth: -66, elevation: 26, size: [26, 74], color: times([1, 0.95, 0.88], 8), foot: times([1, 0.93, 0.84], 4), soft: 0.12 },
      { azimuth: 178, elevation: 70, size: [122, 7], color: times([0.94, 0.97, 1], 13), soft: 0.25 },
      { azimuth: 92, elevation: 14, size: [4.5, 104], color: times([0.86, 0.93, 1], 24), soft: 0.25 },
      { azimuth: -146, elevation: 14, size: [5, 96], color: times([0.92, 0.96, 1], 16), soft: 0.25 },
      { azimuth: 28, elevation: 12, size: [2.4, 80], color: times([1, 0.98, 0.95], 9), soft: 0.4 },
    ],
    key: { azimuth: -56, elevation: 44, color: times([1, 0.94, 0.86], 1.0), softness: 0.17 },
    backdrop: { fill: [0.27, 0.268, 0.272], pool: [0.24, 0.235, 0.232], glows: [NO_GLOW, NO_GLOW] },
  },

  // A tent of white cloth: bright from everywhere, cool from above and peach from below, with two thin black flags that
  // give a white object its outline.
  softbox: {
    dome: { top: [0.8, 0.86, 0.95], horizon: [0.62, 0.64, 0.7], bottom: [0.8, 0.6, 0.5] },
    panels: [
      { azimuth: 0, elevation: 88, size: [100, 100], color: times([0.95, 0.98, 1], 2.1), soft: 0.5, round: 0.4 },
      { azimuth: 180, elevation: 12, size: [80, 60], color: [1.3, 1.24, 1.25], soft: 0.6 },
      { azimuth: 12, elevation: -34, size: [96, 36], color: [1.35, 0.86, 0.66], soft: 0.9 },
      { azimuth: 88, elevation: 8, size: [30, 130], color: gray(0.01), soft: 0.35 },
      { azimuth: -88, elevation: 8, size: [30, 130], color: gray(0.01), soft: 0.35 },
      { azimuth: -36, elevation: 34, size: [30, 44], color: gray(2.6), soft: 0.12 },
    ],
    key: { azimuth: -18, elevation: 72, color: times([1, 0.985, 0.96], 0.5), softness: 0.42 },
    backdrop: {
      fill: [0.62, 0.64, 0.68], pool: [0.24, 0.23, 0.23],
      glows: [{ azimuth: 192, elevation: -62, spread: 40, color: [0.3, 0.1, 0.02] }, NO_GLOW],
    },
  },

  // A dark room with a magenta tube on one side and a cyan one on the other.
  neon: {
    dome: { top: [0.008, 0.005, 0.03], horizon: [0.018, 0.008, 0.05], bottom: [0.012, 0.004, 0.03] },
    panels: [
      { azimuth: -72, elevation: 10, size: [3.4, 118], color: times([1, 0.03, 0.36], 70), soft: 0.35, round: 0.2, roll: 9 },
      { azimuth: -78, elevation: 10, size: [58, 110], color: times([1, 0.03, 0.36], 1.7), soft: 1 },
      { azimuth: 80, elevation: 12, size: [3.4, 118], color: times([0.01, 0.55, 1], 62), soft: 0.35, round: 0.2, roll: -9 },
      { azimuth: 86, elevation: 10, size: [58, 110], color: times([0.01, 0.38, 1], 1.9), soft: 1 },
      { azimuth: 176, elevation: 58, size: [104, 2.8], color: times([0.42, 0.1, 1], 46), soft: 0.35, round: 0.2 },
    ],
    key: { azimuth: -62, elevation: 34, color: times([1, 0.08, 0.4], 0.42), softness: 0.12 },
    backdrop: {
      fill: [0.008, 0.004, 0.022], pool: [0.022, 0.006, 0.06],
      glows: [
        { azimuth: 232, elevation: 0, spread: 21, color: [0.4, 0.008, 0.13] },
        { azimuth: 156, elevation: 4, spread: 26, color: [0.004, 0.16, 0.46] },
      ],
    },
  },

  // The last sun, low from the left, under a sky that is already blue on the other side.
  sunset: {
    dome: { top: [0.05, 0.08, 0.28], horizon: [0.5, 0.17, 0.11], bottom: [0.12, 0.05, 0.05] },
    panels: [
      { azimuth: -74, elevation: 9, size: [146, 32], color: times([1, 0.32, 0.08], 1.7), soft: 1 },
      { azimuth: -68, elevation: 16, size: [15, 15], color: times([1, 0.55, 0.2], 60), soft: 0.12, round: 1 },
      { azimuth: 112, elevation: 34, size: [110, 70], color: times([0.22, 0.32, 1], 1.1), soft: 0.9 },
      { azimuth: 168, elevation: 24, size: [122, 4], color: times([1, 0.3, 0.24], 7), soft: 0.8 },
      { azimuth: 150, elevation: 36, size: [92, 2.6], color: times([1, 0.4, 0.42], 5), soft: 0.8 },
    ],
    key: { azimuth: -66, elevation: 20, color: times([1, 0.44, 0.13], 1.9), softness: 0.045 },
    backdrop: {
      fill: [0.075, 0.06, 0.15], pool: [0.04, 0.015, 0.03],
      glows: [
        { azimuth: 236, elevation: 0, spread: 34, color: [0.5, 0.15, 0.03] },
        { azimuth: 178, elevation: -12, spread: 26, color: [0.13, 0.03, 0.05] },
      ],
    },
  },

  // A museum room in the morning: the sun comes through tall windows, a skylight and a row of spots do the rest.
  gallery: {
    dome: { top: [0.12, 0.135, 0.14], horizon: [0.2, 0.215, 0.215], bottom: [0.13, 0.125, 0.11] },
    panels: [
      { azimuth: 178, elevation: 64, size: [104, 62], color: times([0.82, 0.94, 1], 3.4), foot: times([0.82, 0.94, 1], 2), soft: 0.02, panes: [5, 3] },
      { azimuth: -62, elevation: 20, size: [44, 74], color: times([1, 0.96, 0.86], 3), soft: 0.02, panes: [3, 5] },
      ...[-20, 4, 28, 52].map((azimuth): Panel => (
        { azimuth, elevation: 50, size: [3.6, 3.6], color: times([1, 0.88, 0.7], 70), soft: 0.2, round: 1 }
      )),
      { azimuth: 98, elevation: 10, size: [40, 70], color: times([0.86, 1, 0.97], 1), soft: 0.06 },
    ],
    key: {
      azimuth: -56, elevation: 30, color: times([1, 0.93, 0.79], 1.45), softness: 0.012,
      windows: { opening: 2.5, distance: 3.3, panes: [3, 4] },
    },
    backdrop: {
      fill: [0.16, 0.185, 0.19], pool: [0.05, 0.055, 0.055],
      glows: [{ azimuth: 190, elevation: 34, spread: 26, color: [0.03, 0.04, 0.042] }, NO_GLOW],
    },
  },

  // Moonlight from behind on the right, one warm lamp low on the left, and a city far away.
  night: {
    dome: { top: [0.004, 0.009, 0.03], horizon: [0.008, 0.016, 0.045], bottom: [0.004, 0.006, 0.013] },
    panels: [
      { azimuth: 112, elevation: 30, size: [16, 84], color: times([0.3, 0.54, 1], 7), foot: times([0.26, 0.48, 1], 1.5), soft: 0.3 },
      { azimuth: 128, elevation: 52, size: [11, 11], color: times([0.75, 0.87, 1], 60), soft: 0.12, round: 1 },
      { azimuth: -146, elevation: 34, size: [8, 90], color: times([0.26, 0.48, 1], 5), soft: 0.5 },
      { azimuth: -64, elevation: -2, size: [22, 30], color: times([1, 0.42, 0.1], 9), soft: 0.6, round: 0.8 },
      ...cityLights,
    ],
    key: { azimuth: 132, elevation: 40, color: times([0.4, 0.62, 1], 0.6), softness: 0.06 },
    backdrop: {
      fill: [0.005, 0.01, 0.03], pool: [0.012, 0.028, 0.085],
      glows: [
        { azimuth: 240, elevation: -26, spread: 22, color: [0.16, 0.045, 0.006] },
        { azimuth: 166, elevation: 22, spread: 26, color: [0.006, 0.02, 0.065] },
      ],
    },
  },
};
/** Unit vector for an azimuth and an elevation in degrees. */
export function directionOf(azimuth: number, elevation: number): [number, number, number] {
  const [a, e] = [(azimuth * Math.PI) / 180, (elevation * Math.PI) / 180];
  return [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
}
