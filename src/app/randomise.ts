// Random looks that look chosen. A look starts from one of a few lighting ideas, takes its colours from one harmony in
// OKLCH, where equal numbers look equally light, and keeps every material inside the range where it reads as itself.

import {
  FABRIC_TYPE_PATCH, FABRIC_TYPES, FLUID_DEFAULTS, FLUID_IDS, type FabricType, type FluidId, type HexColor, type Settings,
  type SettingsPatch,
} from '../contracts/settings';

/** Smallest contrast (WCAG ratio) between the fabric and both background colours, and between the fabric and the object. */
export const MIN_CONTRAST = 2.4;

export type Random = () => number;

/** Mulberry32: small, fast, and the same row of numbers for the same seed. */
export function createRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// ---------- colour ----------

/** Lightness 0 to 1, chroma 0 to about 0.3, hue in degrees. Chroma gives way when a screen cannot show the colour. */
export function oklch(lightness: number, chroma: number, hue: number): HexColor {
  const angle = (hue * Math.PI) / 180;
  const linear = (c: number) => {
    const [a, b] = [c * Math.cos(angle), c * Math.sin(angle)];
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  };
  let [low, high] = [0, chroma];
  const fits = (c: number) => linear(c).every((value) => value >= -0.0005 && value <= 1.0005);
  if (fits(high)) low = high;
  else for (let i = 0; i < 12; i++) fits((low + high) / 2) ? (low = (low + high) / 2) : (high = (low + high) / 2);
  const hex = linear(low).map((value) => {
    const within = Math.min(1, Math.max(0, value));
    const shown = within <= 0.0031308 ? 12.92 * within : 1.055 * within ** (1 / 2.4) - 0.055;
    return Math.round(shown * 255).toString(16).padStart(2, '0');
  });
  return `#${hex.join('')}`;
}

export function luminance(hex: string): number {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const value = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
}

export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

/** How different two colours look: the distance in OKLab, where black and white are 1 apart. */
export function difference(a: string, b: string): number {
  const [one, two] = [a, b].map((hex) => {
    const [r, g, blue] = [1, 3, 5].map((at) => {
      const value = parseInt(hex.slice(at, at + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * blue);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * blue);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * blue);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  }) as [number[], number[]];
  return Math.hypot(...one.map((value, i) => value - two[i]!));
}

// ---------- ideas ----------

type Range = readonly [number, number];
interface Tone {
  readonly light: Range;
  readonly chroma: Range;
}
interface Idea {
  /** Hues that make a good wall in this light. Olive and mud are left out. */
  readonly walls: readonly number[];
  /** The hue of the object, counted from the hue of the wall. */
  readonly object: readonly number[];
  readonly back: Tone;
  /** How much darker the second background colour is, and how far its hue moves. */
  readonly fall: Range;
  readonly body: Tone;
  readonly fabric: Tone;
  readonly environments: readonly Settings['light.environment'][];
  readonly key: Range;
}

/** Coral, apricot, butter, mint, aqua, sky, lilac, rose. */
const BRIGHT_WALLS = [28, 58, 88, 165, 205, 245, 300, 355] as const;
/** Oxblood, bottle green, petrol, navy, aubergine, wine. */
const DARK_WALLS = [25, 165, 215, 260, 300, 345] as const;
const THREAD: Tone = { light: [0.13, 0.2], chroma: [0.01, 0.04] };
/** Knit and rubber hide the object, so dark threads would leave nothing but a dark shape. They get a deep colour. */
const CLOSED: Tone = { light: [0.43, 0.5], chroma: [0.14, 0.19] };
/** Warm walls that are not light turn to tan and mustard, so they are lifted by this. */
const lift = (hue: number) => (hue > 75 && hue < 110 ? 0.1 : hue > 15 && hue <= 75 ? 0.07 : 0);
/** These two light the wall so little that a dark one would be black. */
const DIM: readonly Settings['light.environment'][] = ['night', 'neon'];
const IDEAS: readonly Idea[] = [
  // Pale paper, a pale object, dark threads, and one strong colour that is poured.
  {
    walls: BRIGHT_WALLS, object: [0, 40, -40], fall: [0.1, 0.2],
    back: { light: [0.89, 0.94], chroma: [0.04, 0.07] }, body: { light: [0.88, 0.95], chroma: [0.01, 0.04] }, fabric: THREAD,
    environments: ['studio', 'softbox', 'gallery'], key: [1.8, 2.8],
  },
  // A wall in full colour behind an off-white object.
  {
    walls: BRIGHT_WALLS, object: [60, 180], fall: [0.1, 0.18],
    back: { light: [0.71, 0.79], chroma: [0.1, 0.14] }, body: { light: [0.88, 0.94], chroma: [0.02, 0.05] }, fabric: THREAD,
    environments: ['studio', 'softbox', 'gallery'], key: [1.8, 2.6],
  },
  // Tone on tone: wall and object share a hue, and the fluid breaks it.
  {
    walls: BRIGHT_WALLS, object: [0, 12, -12], fall: [0.08, 0.14],
    back: { light: [0.7, 0.77], chroma: [0.1, 0.14] }, body: { light: [0.85, 0.91], chroma: [0.08, 0.12] }, fabric: THREAD,
    environments: ['softbox', 'studio', 'gallery'], key: [1.6, 2.6],
  },
  // A dark room with light threads over a deep colour.
  {
    walls: DARK_WALLS, object: [0, 0, -50], fall: [0.05, 0.1],
    back: { light: [0.33, 0.41], chroma: [0.04, 0.08] }, body: { light: [0.44, 0.56], chroma: [0.1, 0.17] },
    fabric: { light: [0.88, 0.95], chroma: [0.02, 0.06] },
    environments: ['studio', 'night', 'neon'], key: [2.2, 3.4],
  },
  // A dark room and threads in a bright colour over a nearly black object.
  {
    walls: DARK_WALLS, object: [0, 30], fall: [0.04, 0.08],
    back: { light: [0.29, 0.36], chroma: [0.03, 0.06] }, body: { light: [0.28, 0.38], chroma: [0.03, 0.08] },
    fabric: { light: [0.74, 0.84], chroma: [0.15, 0.21] },
    environments: ['night', 'studio', 'softbox'], key: [2.4, 3.6],
  },
];

const VEILED: Tone = { light: [0.78, 0.86], chroma: [0.11, 0.15] };
const METAL: Tone = { light: [0.8, 0.9], chroma: [0.02, 0.09] };
/** Metal shows only through an open net of dark threads. [roughness, metalness, clear coat]: glazed, polished metal, brushed metal, chalk, satin. */
const FINISHES: readonly (readonly [Range, number, Range])[] = [
  [[0.18, 0.32], 0, [0.6, 1]], [[0.08, 0.2], 1, [0, 0.3]], [[0.3, 0.42], 1, [0, 0]], [[0.75, 0.95], 0, [0, 0]], [[0.4, 0.55], 0, [0.1, 0.35]],
];
const KINDS = [
  'knot', 'sphere', 'vase', 'balloonDog', 'statue', 'dragon', 'koi', 'crystals', 'seashell', 'teapot', 'star',
] as const satisfies readonly Settings['object.kind'][];
const PATTERNS = ['stripes', 'dots', 'stars', 'swirl'] as const;
interface Pigment {
  readonly hue: number;
  readonly light: number;
  readonly chroma: number;
}
/** Red, orange, amber, teal, ultramarine, violet, magenta: each at the lightness where it is strongest. */
const PIGMENTS: readonly Pigment[] = [
  { hue: 27, light: 0.56, chroma: 0.22 }, { hue: 47, light: 0.68, chroma: 0.19 }, { hue: 76, light: 0.79, chroma: 0.17 },
  { hue: 185, light: 0.6, chroma: 0.12 }, { hue: 264, light: 0.44, chroma: 0.27 }, { hue: 296, light: 0.44, chroma: 0.24 },
  { hue: 357, light: 0.58, chroma: 0.23 },
];
/** The poured colour is the accent, so it keeps this distance from the wall, in degrees of hue. */
const ACCENT_DISTANCE = 80;
const distance = (a: number, b: number) => 180 - Math.abs((Math.abs(a - b) % 360) - 180);
/** How far the poured colour stays from the fabric and from the object below it. */
export const MIN_DIFFERENCE = 0.24;
/** Peach, tan and brown look like skin under a sheer fabric, so an object turns to pink or yellow there. */
const offSkin = (hue: number) => (hue % 360 < 5 || hue % 360 > 90 ? hue : hue % 360 < 50 ? 350 : 98);
/**
 * Glue is milky and water nearly clear, whatever their hue is. Warm water looks dirty, so it stays between aqua and blue.
 * On something light or on lace only its colour shows, so there it is deeper. On dark cloth a colour would turn grey.
 */
const FLUID_COLOURS: Readonly<Record<FluidId, (pigment: Pigment, deep: boolean) => HexColor>> = {
  ink: ({ hue, light, chroma }) => oklch(light, chroma, hue),
  water: ({ hue }, deep) => {
    const cool = hue > 180 && hue < 270 ? hue : 220;
    return deep ? oklch(0.82, 0.1, cool) : oklch(0.95, 0.025, cool);
  },
  glue: ({ hue, chroma }) => oklch(0.88, chroma * 0.45, hue),
  jelly: ({ hue, light, chroma }) => oklch(light + 0.08, chroma, hue),
};

/** Every call gives a new look for the groups that randomise may touch. Two in a row never share idea, object or fabric. */
export function createRandomiser(random: Random): () => SettingsPatch {
  const between = ([low, high]: Range) => low + random() * (high - low);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const other = <T>(list: readonly T[], last: T | undefined) => pick(list.filter((item) => item !== last));
  const tone = ({ light, chroma }: Tone, hue: number) => oklch(between(light), between(chroma), hue);
  const near = (value: number, spread: number, low = 0, high = 1) => round(Math.min(high, Math.max(low, value + (random() * 2 - 1) * spread)));
  let hue: number | undefined;
  let idea: Idea | undefined;
  let kind: (typeof KINDS)[number] | undefined;
  let type: FabricType | undefined;

  return () => {
    idea = other(IDEAS, idea);
    const last = hue;
    hue = pick(idea.walls.filter((wall) => last === undefined || distance(wall, last) > 45));
    kind = other(KINDS, kind);
    type = other(FABRIC_TYPES, type);

    // The light of the evening is left to the user: on most of these walls it turns to mud.
    const environment = pick(idea.environments);
    const dim = DIM.includes(environment);
    const backLight = Math.min(0.95, between(idea.back.light) + lift(hue) + (dim ? 0.16 : 0));
    const backChroma = between(idea.back.chroma) * (dim ? 1.8 : 1);
    const colorA = oklch(backLight, backChroma, hue);
    const colorB = oklch(backLight - between(idea.fall), backChroma * 1.15, hue + between([-18, 18]));
    const showsMetal = type === 'fishnet' && idea.fabric === THREAD;
    const [roughness, metalness, clearcoat] = pick(FINISHES.filter(([, metal]) => !metal || showsMetal));
    // A metal has no colour of its own but what it mirrors, so it has to be light.
    const wish = offSkin(hue + pick(idea.object));
    // Under dark nylon and wet wool yellow turns to olive and a pale object to grey, so there it gets a real colour.
    const veiled = (type === 'nylon' || type === 'knit') && idea.fabric === THREAD;
    const body = metalness ? tone(METAL, wish) : veiled ? tone(VEILED, wish % 360 > 50 && wish % 360 < 150 ? 185 : wish) : tone(idea.body, wish);
    const isClosed = idea.fabric === THREAD && (type === 'knit' || type === 'latex');
    // Deep yellow is brown, so a yellow wall gets bottle green.
    const deepHue = hue > 50 && hue < 110 ? 160 : hue;
    const fabric = isClosed ? apart(CLOSED, deepHue, [colorA, colorB, body])
      : apart(idea.fabric, idea.fabric.chroma[0] > 0.1 ? offSkin(hue + pick([0, 0, 30])) : hue + pick([0, 0, 30]), [colorA, colorB, body]);
    const wall = hue;
    /** What the fluid lies on: closed fabric hides the object. */
    const ground = type === 'knit' || type === 'latex' ? fabric : body;
    const deep = type === 'lace' || luminance(ground) > 0.3;
    // Neon light turns everything pale to violet.
    const free = PIGMENTS.filter((one) => distance(one.hue, wall) >= ACCENT_DISTANCE && !(environment === 'neon' && one.hue === 296));
    const stands = (one: Pigment) => Math.min(...[fabric, ground].map((other) => difference(FLUID_COLOURS.ink(one, deep), other)));
    const clear = free.filter((one) => stands(one) >= MIN_DIFFERENCE);
    const pigment = clear.length > 0 ? pick(clear) : [...PIGMENTS].sort((a, b) => stands(b) - stands(a))[0]!;
    const fluidHue = pigment.hue;
    // At most one decal. Two patterns and a weave are too many.
    const decal = random() < 0.3 ? pick(['object', 'object', 'fabric'] as const) : null;
    const look = FABRIC_TYPE_PATCH[type];

    return {
      ...Object.fromEntries(FLUID_IDS.flatMap((id) => {
        const of = FLUID_DEFAULTS[id];
        return Object.entries({
          viscosity: near(of.viscosity, 0.08), stickiness: near(of.stickiness, 0.12), stringiness: near(of.stringiness, 0.08),
          elasticity: near(of.elasticity, 0.05), surfaceTension: near(of.surfaceTension, 0.08), density: near(of.density, 0.05, 0.5, 2),
          color: FLUID_COLOURS[id](pigment, deep), gloss: near(of.gloss, 0.05), transparency: near(of.transparency, 0.1),
          stainStrength: near(of.stainStrength, 0.05), dryingSpeed: near(of.dryingSpeed, 0.05),
        }).map(([key, value]) => [`fluid.${id}.${key}`, value]);
      })),
      ...look,
      'fabric.type': type,
      'fabric.color': fabric,
      'fabric.netSize': round(look['fabric.netSize']! * between([0.8, 1.3]), 3),
      'fabric.threadThickness': near(look['fabric.threadThickness']!, 0.03, 0.08),
      'fabric.sheerness': type === 'latex' ? pick([0, 0, 0.25]) : near(look['fabric.sheerness']!, 0.06),
      'fabric.sheen': near(look['fabric.sheen']!, 0.12),
      'object.kind': kind, 'object.color': body,
      'object.roughness': round(between(roughness)), 'object.metalness': metalness, 'object.clearcoat': round(between(clearcoat)),
      ...decalPatch('object', decal === 'object' ? pick(PATTERNS) : 'none', oklch(0.68, 0.18, fluidHue - 25)),
      ...decalPatch('fabric', decal === 'fabric' ? pick(PATTERNS) : 'none', oklch(luminance(fabric) > 0.3 ? 0.55 : 0.8, 0.17, fluidHue)),
      'light.environment': environment,
      'light.intensity': step(between(dim ? [1.5, 1.9] : [0.95, 1.3]), 0.05), 'light.rotation': Math.round(random() * 360), 'light.key': round(between(idea.key), 1),
      'background.mode': pick(['gradient', 'gradient', 'gradient', 'solid', 'grid'] as const), 'background.colorA': colorA, 'background.colorB': colorB,
      'post.exposure': step(between([-0.1, 0.2]), 0.05), 'post.toneMapping': 'neutral',
      'post.bloom': round(between([0.05, 0.35])), 'post.depthOfField': random() < 0.2 ? round(between([0.15, 0.35])) : 0,
      'post.grain': round(between([0, 0.1])), 'post.vignette': round(between([0.05, 0.35])),
    };
  };

  function decalPatch(on: 'object' | 'fabric', pattern: 'none' | (typeof PATTERNS)[number], color: HexColor): SettingsPatch {
    return {
      [`decal.${on}.pattern`]: pattern, [`decal.${on}.color`]: color, [`decal.${on}.u`]: 0.25, [`decal.${on}.v`]: 0.5,
      [`decal.${on}.scale`]: round(between([0.3, 0.6])), [`decal.${on}.rotation`]: Math.round(between([-35, 35])), [`decal.${on}.opacity`]: 1,
    };
  }

  /** A colour of this tone, pushed on toward black or white until it stands out from all the others. */
  function apart(wanted: Tone, colourHue: number, others: readonly HexColor[]): HexColor {
    const chroma = between(wanted.chroma);
    let light = between(wanted.light);
    const toward = light > 0.5 ? 0.02 : -0.02;
    for (;;) {
      const colour = oklch(light, chroma, colourHue);
      if (light <= 0.02 || light >= 1 || others.every((one) => contrast(colour, one) >= MIN_CONTRAST)) return colour;
      light += toward;
    }
  }
}

const round = (value: number, digits = 2) => Number(value.toFixed(digits));
const step = (value: number, size: number) => round(Math.round(value / size) * size);
