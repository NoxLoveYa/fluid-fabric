// file: src/contracts/settings.ts
export type FluidId = 'ink' | 'water' | 'glue' | 'jelly';
export const FLUID_IDS: readonly FluidId[] = ['ink', 'water', 'glue', 'jelly'];

export type FabricType = 'nylon' | 'fishnet' | 'lace' | 'knit' | 'latex';
export const FABRIC_TYPES: readonly FabricType[] = ['nylon', 'fishnet', 'lace', 'knit', 'latex'];

export type ObjectKind = 'knot' | 'sphere' | 'vase' | 'balloonDog' | 'statue'
  | 'dragon' | 'koi' | 'crystals' | 'seashell' | 'teapot' | 'star' | 'upload';
export type TierId = 'lite' | 'low' | 'medium' | 'high';
export type HexColor = `#${string}`;

export type SettingGroup =
  | 'fluid' | 'pour' | 'fabric' | 'object' | 'decal' | 'light' | 'background'
  | 'style' | 'post' | 'tool' | 'world' | 'quality';

/** Which side reads the value. 'app' means the application shell only. */
export type SettingConsumer = 'sim' | 'render' | 'both' | 'app';
/** 'rebuild' values recreate the simulation, so the panel applies them on release, not while dragging. */
export type ApplyMode = 'live' | 'rebuild';

interface DefBase {
  readonly label: string;
  readonly group: SettingGroup;
  readonly consumer: SettingConsumer;
  readonly apply: ApplyMode;
}
export interface NumberDef extends DefBase {
  readonly kind: 'number';
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly default: number;
}
export interface ColorDef extends DefBase {
  readonly kind: 'color';
  readonly default: HexColor;
}
export interface ChoiceDef<T extends string> extends DefBase {
  readonly kind: 'choice';
  readonly options: readonly T[];
  readonly default: T;
}
export type SettingDef = NumberDef | ColorDef | ChoiceDef<string>;

function num(
  group: SettingGroup, label: string, min: number, max: number, step: number,
  def: number, consumer: SettingConsumer,
): NumberDef {
  return { kind: 'number', group, label, min, max, step, default: def, consumer, apply: 'live' };
}
function color(group: SettingGroup, label: string, def: HexColor, consumer: SettingConsumer): ColorDef {
  return { kind: 'color', group, label, default: def, consumer, apply: 'live' };
}
function choice<const T extends string>(
  group: SettingGroup, label: string, options: readonly T[], def: NoInfer<T>,
  consumer: SettingConsumer, apply: ApplyMode = 'live',
): ChoiceDef<T> {
  return { kind: 'choice', group, label, options, default: def, consumer, apply };
}

export interface FluidParams {
  viscosity: number;
  stickiness: number;
  stringiness: number;
  /** Elasticity and bounce. */
  elasticity: number;
  surfaceTension: number;
  /** Relative to water, which is 1. */
  density: number;
  color: HexColor;
  gloss: number;
  /** 0 is opaque paint, 1 is clear glass. Sets the absorption coefficient. */
  transparency: number;
  stainStrength: number;
  /** 0 almost never dries, 1 dries in about four seconds. */
  dryingSpeed: number;
}

export const FLUID_DEFAULTS: Readonly<Record<FluidId, Readonly<FluidParams>>> = {
  ink: {
    viscosity: 0.15, stickiness: 0.55, stringiness: 0.25, elasticity: 0, surfaceTension: 0.45, density: 1,
    color: '#5a1fd1', gloss: 0.95, transparency: 0.35, stainStrength: 0.85, dryingSpeed: 0.15,
  },
  water: {
    viscosity: 0.02, stickiness: 0.2, stringiness: 0, elasticity: 0, surfaceTension: 0.6, density: 1,
    color: '#cfe9ff', gloss: 1, transparency: 0.95, stainStrength: 0.05, dryingSpeed: 0.6,
  },
  glue: {
    viscosity: 0.75, stickiness: 0.9, stringiness: 0.9, elasticity: 0.1, surfaceTension: 0.5, density: 1.1,
    color: '#f4efe2', gloss: 0.8, transparency: 0.2, stainStrength: 0.15, dryingSpeed: 0.25,
  },
  jelly: {
    viscosity: 0.4, stickiness: 0.35, stringiness: 0.2, elasticity: 0.85, surfaceTension: 0.7, density: 1.05,
    color: '#ff3b6b', gloss: 0.9, transparency: 0.55, stainStrength: 0.1, dryingSpeed: 0.05,
  },
};

export type FluidSettingKey = `fluid.${FluidId}.${keyof FluidParams}`;
type FluidDefs = {
  readonly [K in FluidSettingKey]: K extends `fluid.${FluidId}.color` ? ColorDef : NumberDef;
};

function fluidDefs(): FluidDefs {
  const out: Record<string, SettingDef> = {};
  for (const id of FLUID_IDS) {
    const d = FLUID_DEFAULTS[id];
    const n = (key: keyof FluidParams, label: string, def: number, consumer: SettingConsumer, min = 0, max = 1) => {
      out[`fluid.${id}.${key}`] = num('fluid', label, min, max, 0.01, def, consumer);
    };
    n('viscosity', 'Viscosity', d.viscosity, 'sim');
    n('stickiness', 'Stickiness', d.stickiness, 'sim');
    n('stringiness', 'Stringiness', d.stringiness, 'sim');
    n('elasticity', 'Elasticity and bounce', d.elasticity, 'sim');
    n('surfaceTension', 'Surface tension', d.surfaceTension, 'sim');
    n('density', 'Density', d.density, 'sim', 0.5, 2);
    out[`fluid.${id}.color`] = color('fluid', 'Colour', d.color, 'both');
    n('gloss', 'Gloss', d.gloss, 'both');
    n('transparency', 'Transparency', d.transparency, 'render');
    n('stainStrength', 'Stain strength', d.stainStrength, 'sim');
    n('dryingSpeed', 'Drying speed', d.dryingSpeed, 'sim');
  }
  return out as unknown as FluidDefs;
}

const DECAL_PATTERNS = ['none', 'stripes', 'dots', 'stars', 'swirl', 'image'] as const;

export const SETTINGS_SCHEMA = {
  ...fluidDefs(),

  'pour.fluid': choice('pour', 'Fluid', FLUID_IDS, 'ink', 'both'),
  'pour.radius': num('pour', 'Rope thickness (units)', 0.012, 0.06, 0.001, 0.02, 'sim'),
  'pour.speed': num('pour', 'Pour speed (units/s)', 0.3, 3, 0.05, 1.2, 'sim'),
  'pour.height': num('pour', 'Pour height (units)', 0.1, 1.2, 0.01, 0.45, 'sim'),

  'fabric.type': choice('fabric', 'Fabric', FABRIC_TYPES, 'fishnet', 'both'),
  'fabric.netSize': num('fabric', 'Net size (units)', 0.008, 0.2, 0.001, 0.085, 'both'),
  'fabric.threadThickness': num('fabric', 'Thread thickness', 0.02, 0.6, 0.01, 0.11, 'both'),
  'fabric.sheerness': num('fabric', 'Sheerness', 0, 1, 0.01, 0, 'render'),
  'fabric.color': color('fabric', 'Colour', '#0b0a0d', 'render'),
  'fabric.sheen': num('fabric', 'Sheen', 0, 1, 0.01, 0.35, 'render'),
  'fabric.stretch': num('fabric', 'Stretch', 0, 1, 0.01, 0.6, 'sim'),
  'fabric.tearStrength': num('fabric', 'Tear strength', 0, 1, 0.01, 0.45, 'sim'),

  'object.kind': choice(
    'object', 'Object', [
      'knot', 'sphere', 'vase', 'balloonDog', 'statue', 'dragon', 'koi', 'crystals', 'seashell', 'teapot', 'star', 'upload',
    ], 'knot', 'app', 'rebuild',
  ),
  'object.color': color('object', 'Colour', '#e9e2d8', 'render'),
  'object.roughness': num('object', 'Roughness', 0, 1, 0.01, 0.35, 'render'),
  'object.metalness': num('object', 'Metalness', 0, 1, 0.01, 0, 'render'),
  'object.clearcoat': num('object', 'Clear coat', 0, 1, 0.01, 0.8, 'render'),

  'decal.object.pattern': choice('decal', 'Object decal', DECAL_PATTERNS, 'none', 'render'),
  'decal.object.color': color('decal', 'Object decal colour', '#ff7a3d', 'render'),
  'decal.object.u': num('decal', 'Object decal around', 0, 1, 0.005, 0.25, 'render'),
  'decal.object.v': num('decal', 'Object decal height', 0, 1, 0.005, 0.5, 'render'),
  'decal.object.scale': num('decal', 'Object decal size', 0.05, 1, 0.01, 0.35, 'render'),
  'decal.object.rotation': num('decal', 'Object decal angle (degrees)', -180, 180, 1, 0, 'render'),
  'decal.object.opacity': num('decal', 'Object decal opacity', 0, 1, 0.01, 1, 'render'),
  'decal.fabric.pattern': choice('decal', 'Fabric decal', DECAL_PATTERNS, 'none', 'render'),
  'decal.fabric.color': color('decal', 'Fabric decal colour', '#f2d14b', 'render'),
  'decal.fabric.u': num('decal', 'Fabric decal around', 0, 1, 0.005, 0.25, 'render'),
  'decal.fabric.v': num('decal', 'Fabric decal along', 0, 1, 0.005, 0.5, 'render'),
  'decal.fabric.scale': num('decal', 'Fabric decal size', 0.05, 1, 0.01, 0.35, 'render'),
  'decal.fabric.rotation': num('decal', 'Fabric decal angle (degrees)', -180, 180, 1, 0, 'render'),
  'decal.fabric.opacity': num('decal', 'Fabric decal opacity', 0, 1, 0.01, 1, 'render'),

  'light.environment': choice(
    'light', 'Environment', ['studio', 'softbox', 'neon', 'sunset', 'gallery', 'night'], 'studio', 'render',
  ),
  'light.intensity': num('light', 'Environment light', 0, 3, 0.05, 1, 'render'),
  'light.rotation': num('light', 'Environment angle (degrees)', 0, 360, 1, 0, 'render'),
  'light.key': num('light', 'Key light', 0, 6, 0.1, 2, 'render'),

  'background.mode': choice(
    'background', 'Background', ['solid', 'gradient', 'grid', 'halftone', 'speedLines', 'image'], 'gradient', 'render',
  ),
  'background.colorA': color('background', 'Colour A', '#f7d9b8', 'render'),
  'background.colorB': color('background', 'Colour B', '#e39468', 'render'),

  'style.mode': choice('style', 'Drawing style', ['realistic', 'toon'], 'realistic', 'render'),
  /** Tones of light and shadow on one surface. */
  'style.bands': num('style', 'Tones', 2, 5, 1, 3, 'render'),
  'style.outline': num('style', 'Outline', 0, 1, 0.01, 0.5, 'render'),
  'style.outlineColor': color('style', 'Outline colour', '#17131f', 'render'),

  'post.exposure': num('post', 'Exposure (stops)', -3, 3, 0.05, 0, 'render'),
  'post.toneMapping': choice('post', 'Tone mapping', ['neutral', 'agx', 'aces', 'none'], 'neutral', 'render'),
  'post.bloom': num('post', 'Bloom', 0, 1.5, 0.01, 0.18, 'render'),
  'post.depthOfField': num('post', 'Depth of field', 0, 1, 0.01, 0, 'render'),
  'post.grain': num('post', 'Grain', 0, 1, 0.01, 0.06, 'render'),
  'post.vignette': num('post', 'Vignette', 0, 1, 0.01, 0.2, 'render'),

  'tool.radius': num('tool', 'Tool size (units)', 0.02, 0.4, 0.005, 0.08, 'both'),
  'tool.strength': num('tool', 'Tool strength', 0, 1, 0.01, 0.6, 'sim'),

  'world.gravity': num('world', 'Gravity (units/s²)', 0, 20, 0.1, 9.8, 'app'),
  'world.tiltX': num('world', 'Tilt forward (degrees)', -180, 180, 1, 0, 'app'),
  'world.tiltZ': num('world', 'Tilt sideways (degrees)', -180, 180, 1, 0, 'app'),
  'world.timeScale': num('world', 'Speed', 0.1, 1, 0.05, 1, 'app'),

  'quality.tier': choice('quality', 'Quality', ['auto', 'low', 'medium', 'high'], 'auto', 'app', 'rebuild'),
} as const satisfies Record<string, SettingDef>;

export type SettingsSchema = typeof SETTINGS_SCHEMA;
export type SettingKey = keyof SettingsSchema;
type ValueOf<D> =
  D extends ChoiceDef<infer T> ? T : D extends NumberDef ? number : D extends ColorDef ? HexColor : never;
export type Settings = { -readonly [K in SettingKey]: ValueOf<SettingsSchema[K]> };
export type SettingsPatch = Partial<Settings>;

export function defaultSettings(): Settings {
  const out: Record<string, number | string> = {};
  for (const [key, def] of Object.entries(SETTINGS_SCHEMA)) out[key] = def.default;
  return out as unknown as Settings;
}

/** Choosing a fabric type applies this patch, so each type starts out looking like itself. */
export const FABRIC_TYPE_PATCH: Readonly<Record<FabricType, SettingsPatch>> = {
  fishnet: {
    'fabric.netSize': 0.085, 'fabric.threadThickness': 0.11, 'fabric.sheerness': 0, 'fabric.color': '#0b0a0d',
    'fabric.sheen': 0.35, 'fabric.stretch': 0.6, 'fabric.tearStrength': 0.45,
  },
  nylon: {
    'fabric.netSize': 0.012, 'fabric.threadThickness': 0.35, 'fabric.sheerness': 0.75, 'fabric.color': '#1a1418',
    'fabric.sheen': 0.5, 'fabric.stretch': 0.7, 'fabric.tearStrength': 0.3,
  },
  lace: {
    'fabric.netSize': 0.12, 'fabric.threadThickness': 0.18, 'fabric.sheerness': 0.35, 'fabric.color': '#101014',
    'fabric.sheen': 0.2, 'fabric.stretch': 0.4, 'fabric.tearStrength': 0.4,
  },
  knit: {
    'fabric.netSize': 0.05, 'fabric.threadThickness': 0.5, 'fabric.sheerness': 0.1, 'fabric.color': '#8a2f3a',
    'fabric.sheen': 0.1, 'fabric.stretch': 0.5, 'fabric.tearStrength': 0.7,
  },
  latex: {
    'fabric.netSize': 0.05, 'fabric.threadThickness': 0.5, 'fabric.sheerness': 0, 'fabric.color': '#15151a',
    'fabric.sheen': 1, 'fabric.stretch': 0.85, 'fabric.tearStrength': 0.6,
  },
};

/** Randomise touches only these groups. */
export const RANDOMISE_GROUPS: readonly SettingGroup[] = [
  'fluid', 'fabric', 'object', 'decal', 'light', 'background', 'post',
];
