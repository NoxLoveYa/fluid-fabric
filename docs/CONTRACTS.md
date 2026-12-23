# Contracts

These are the exact TypeScript interfaces between the simulation (dev) and the rendering, UI and app shell (frontend). The reasons behind them are in [ARCHITECTURE.md](ARCHITECTURE.md), and the parts that build them are in [WORKPLAN.md](WORKPLAN.md).

## Rules

- Part C0 copies every code block below into the file named on its first line, without changes. After C0 the folder `src/contracts/` is frozen.
- A contract change is one small commit on `main` that edits this document, `src/contracts/` and `src/stub/` together. Both worktrees rebase on it before they continue. Nobody changes a contract inside a feature branch.
- The front end imports from `src/contracts/` and calls a `SimulationFactory`. It never imports from `src/sim/`, `src/simCpu/` or `src/geometry/`, except in `src/app/createSimulation.ts` and `src/app/loadObject.ts`.
- The simulation never imports from `src/render/`, `src/ui/` or `src/app/`.
- Units: one world unit is the radius of the sphere that the object is normalised into, centred on the origin. The Y axis points up, coordinates are right-handed, time is in seconds, and colours in buffers and textures are linear RGB. Colours in settings are sRGB hex strings.
- "Premultiplied" means that RGB is already multiplied by the amount stored in A.

## Settings schema

Settings are one flat record. The same schema drives validation, the panel, randomise, presets, the share link and local saves. Every number is a normalised artist value unless its label names a unit; the mapping to physical values is in [ARCHITECTURE.md, "One solver, four fluids"](ARCHITECTURE.md#one-solver-four-fluids).

```ts
// file: src/contracts/settings.ts
export type FluidId = 'ink' | 'water' | 'glue' | 'jelly';
export const FLUID_IDS: readonly FluidId[] = ['ink', 'water', 'glue', 'jelly'];

export type FabricType = 'nylon' | 'fishnet' | 'lace' | 'knit' | 'latex';
export const FABRIC_TYPES: readonly FabricType[] = ['nylon', 'fishnet', 'lace', 'knit', 'latex'];

export type ObjectKind = 'knot' | 'sphere' | 'vase' | 'balloonDog' | 'statue' | 'upload';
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
    'object', 'Object', ['knot', 'sphere', 'vase', 'balloonDog', 'statue', 'upload'], 'knot', 'app', 'rebuild',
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
```

The group `style` chooses how the scene is drawn. `bands`, `outline` and `outlineColor` do nothing while `style.mode` is `realistic`. Randomise leaves the style as it is, so a drawing stays a drawing. A link or a save from before this group opens in `realistic`, because a missing key means the default.

Randomise never picks `object.kind = 'upload'`, `background.mode = 'image'` or a decal pattern of `'image'`, because those need a file from the user. A value that arrives from a link or a save is clamped to its range; an unknown key is dropped; an invalid choice becomes the default.

### Share link and local save

- The link is `#s=1.<payload>`. The payload is the JSON of only those settings that differ from `defaultSettings()`, compressed with `CompressionStream('deflate-raw')` and encoded as base64url without padding. The leading `1` is the format version.
- Uploaded files are never in the link. A link that refers to `upload` or `image` opens with the knot, the gradient or no decal, and a notice says that the file was not included.
- Local saves use `localStorage` key `fluid-fabric.saves.v1`, which holds `SavedLook[]`. Uploaded files live in IndexedDB database `fluid-fabric`, store `assets`, keyed by `AssetSlot`.

```ts
// file: src/contracts/persistence.ts
import type { SettingsPatch } from './settings';

export const SHARE_VERSION = 1;
export const SAVES_KEY = 'fluid-fabric.saves.v1';

export type AssetSlot = 'objectModel' | 'backgroundImage' | 'objectDecal' | 'fabricDecal';

/** `patch` holds only the differences from the defaults. */
export interface SavedLook {
  readonly id: string;
  readonly name: string;
  readonly savedAt: string;
  readonly patch: SettingsPatch;
}
export interface Preset {
  readonly id: string;
  readonly name: string;
  readonly patch: SettingsPatch;
}
```

## Quality tiers

```ts
// file: src/contracts/quality.ts
import type { TierId } from './settings';

export interface TierSpec {
  /** Fabric cells [around, along] for a closed tube (the knot). Multiples of 4. */
  readonly tubeGrid: readonly [number, number];
  /** Fabric cells [around, along] for an open sleeve (every other object). Multiples of 4. */
  readonly sleeveGrid: readonly [number, number];
  readonly maxParticles: number;
  /** Rest distance between particles, in world units. */
  readonly particleSpacing: number;
  readonly substepsPerTick: number;
  readonly fabricIterations: number;
  readonly sdfResolution: number;
  /** Stain, film and moisture map texels per fabric cell, on each axis. */
  readonly texelsPerCell: number;
  readonly maxLooseThreads: number;
  /** Largest device pixel ratio that the renderer uses. */
  readonly maxPixelRatio: number;
  /** Resolution of the fluid passes relative to the main image. */
  readonly fluidScale: number;
}

export const TICK_RATE = 120;
export const MAX_TICKS_PER_FRAME = 3;
export const LOOSE_THREAD_SEGMENTS = 7;

export const TIER_SPECS: Readonly<Record<TierId, TierSpec>> = {
  high: {
    tubeGrid: [64, 512], sleeveGrid: [256, 128], maxParticles: 65536, particleSpacing: 0.0125,
    substepsPerTick: 2, fabricIterations: 3, sdfResolution: 128, texelsPerCell: 8, maxLooseThreads: 512,
    maxPixelRatio: 2, fluidScale: 1,
  },
  medium: {
    tubeGrid: [48, 384], sleeveGrid: [192, 96], maxParticles: 32768, particleSpacing: 0.0155,
    substepsPerTick: 2, fabricIterations: 2, sdfResolution: 96, texelsPerCell: 8, maxLooseThreads: 256,
    maxPixelRatio: 1.5, fluidScale: 0.75,
  },
  low: {
    tubeGrid: [32, 256], sleeveGrid: [128, 64], maxParticles: 12288, particleSpacing: 0.021,
    substepsPerTick: 1, fabricIterations: 2, sdfResolution: 64, texelsPerCell: 8, maxLooseThreads: 128,
    maxPixelRatio: 1, fluidScale: 0.5,
  },
  lite: {
    tubeGrid: [32, 128], sleeveGrid: [64, 64], maxParticles: 4096, particleSpacing: 0.03,
    substepsPerTick: 1, fabricIterations: 1, sdfResolution: 64, texelsPerCell: 4, maxLooseThreads: 0,
    maxPixelRatio: 1, fluidScale: 0.5,
  },
};
```

`lite` is used only by the WebGL2 fallback and is not a choice in the panel. Changing the tier rebuilds the simulation and clears the scene.

## Geometry

```ts
// file: src/contracts/geometry.ts
import type { ObjectKind } from './settings';

/** Already normalised: centred on the origin and inside a sphere of radius 1. */
export interface ObjectMeshData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly topology: FabricTopology;
}

/** How the fabric is generated around the object. */
export type FabricTopology =
  | {
      readonly kind: 'tube';
      /** Points on the closed centre line, xyz packed, without a repeated last point. */
      readonly centreLine: Float32Array;
      readonly radius: number;
    }
  | { readonly kind: 'sleeve'; readonly axis: 'x' | 'y' | 'z' };

export type ObjectSource =
  | { readonly kind: Exclude<ObjectKind, 'upload'> }
  | { readonly kind: 'upload'; readonly file: File };

export type ObjectLoadErrorCode = 'unsupported-format' | 'too-large' | 'too-many-triangles' | 'empty' | 'parse-failed';
export class ObjectLoadError extends Error {
  constructor(readonly code: ObjectLoadErrorCode, message: string) {
    super(message);
    this.name = 'ObjectLoadError';
  }
}
export const UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
export const UPLOAD_MAX_TRIANGLES = 500_000;

/** Exported as `buildObject` from src/geometry/index.ts. Rejects with ObjectLoadError. */
export type BuildObject = (source: ObjectSource) => Promise<ObjectMeshData>;
```

## Weave

The simulation decides whether a particle fits through an opening, and the renderer draws that same opening. Both must therefore use one definition. The tile is generated once per fabric type on the CPU by `buildWeaveTile` in `src/geometry/weaveTile.ts`; the functions below are the reference that the WGSL and TSL versions are tested against.

```ts
// file: src/contracts/weave.ts
import type { FabricType } from './settings';

export const WEAVE_TILE_SIZE = 256;
export const COVERAGE_STEPS = 64;

/**
 * One repeat of the weave, RGBA8, row-major, repeating on both axes.
 * R: distance to the nearest thread centre line, where 0 is the centre and 1 is half a cell away, times FINENESS.
 * G: thread height, where 0 is the under-thread and 1 is the over-thread.
 * B: thread direction as angle / PI, measured from the +u axis.
 * A: motif fill for lace, which is 0 in the net and 1 inside a dense motif. It is 0 for other types.
 */
export interface WeaveTile {
  readonly type: FabricType;
  readonly size: typeof WEAVE_TILE_SIZE;
  readonly data: Uint8Array;
  /** coverage[i] is the share of the tile whose R is below i / (COVERAGE_STEPS - 1). */
  readonly coverage: Float32Array;
}
export type BuildWeaveTile = (type: FabricType) => WeaveTile;

/**
 * Channel R of a tile is `2 * fineness * distance`, with the distance in repeats. Above 1 the threads are drawn
 * thinner for the same thickness setting, which leaves room for detail inside one repeat.
 */
export const FINENESS: Readonly<Record<FabricType, number>> = { nylon: 2.4, fishnet: 1, lace: 5, knit: 6, latex: 1 };

/** Whole repeats around and along the fabric, so that the pattern closes without a seam. */
export function weaveCells(uvWorldSize: readonly [number, number], netSize: number): [number, number] {
  return [
    Math.max(3, Math.round(uvWorldSize[0] / netSize)),
    Math.max(3, Math.round(uvWorldSize[1] / netSize)),
  ];
}

/**
 * Half width of a thread in the unit of tile channel R. That unit grows with the stretch, so the exponent 1.5 makes a
 * thread thinner in world units by the square root of the stretch, which keeps its volume.
 */
export function threadHalfWidth(threadThickness: number, strainU: number, strainV: number): number {
  const stretch = Math.max(0.25, Math.sqrt(Math.max(0, strainU * strainV)));
  return Math.min(1, threadThickness / stretch ** 1.5);
}

/**
 * Distance in world units from a point to the edge of the nearest thread. Negative means on a thread.
 * Latex is always closed. Lace motifs (A above 0.5) are always closed.
 */
export function openingClearance(
  tileR: number, tileA: number, type: FabricType, netSize: number,
  halfWidth: number, strainU: number, strainV: number,
): number {
  if (type === 'latex' || tileA > 0.5) return -0.5 * netSize;
  return (tileR - halfWidth) * 0.5 * netSize * Math.min(strainU, strainV) / FINENESS[type];
}
```

The tile coordinate of a point is `gridUv * weaveCells(...)`. "Strain" is always current length divided by rest length, so 1 means relaxed.

## Simulation

```ts
// file: src/contracts/simulation.ts
import type {
  BufferAttribute, Data3DTexture, ExternalTexture, IndirectStorageBufferAttribute, Texture, WebGPURenderer,
} from 'three/webgpu';
import type { ObjectMeshData } from './geometry';
import type { FluidId, SettingKey, Settings, TierId } from './settings';

export type Vec3 = readonly [number, number, number];

/** Created by src/app/gpuContext.ts. `device` is null when the backend is webgl2. */
export interface GpuContext {
  readonly backend: 'webgpu' | 'webgl2';
  readonly renderer: WebGPURenderer;
  readonly device: GPUDevice | null;
}

// ---------- input ----------

export type SimTool = 'pour' | 'grab' | 'poke' | 'cut' | 'blow' | 'wipe';

/** 'hover' performs no action. It only asks for a 'pointerHit' event. */
export type PointerPhase = 'hover' | 'down' | 'move' | 'up' | 'cancel';

export interface PointerSample {
  readonly pointerId: number;
  readonly tool: SimTool;
  readonly phase: PointerPhase;
  /** World-space ray through the pointer. `direction` has length 1. */
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** 0 to 1. A mouse sends 1. */
  readonly pressure: number;
}

export interface FrameInput {
  /** Real time since the last call. The simulation clamps it to 0.05. */
  readonly deltaSeconds: number;
  /** 0 pauses. Otherwise 0.1 to 1. */
  readonly timeScale: number;
  /** World-space acceleration, after the tilt was applied. */
  readonly gravity: Vec3;
  readonly cameraForward: Vec3;
  /** In time order. A held pointer sends one 'move' sample every frame, even when it is still. */
  readonly pointers: readonly PointerSample[];
}

export type SimCommand =
  | { readonly type: 'reset'; readonly scope: 'all' | 'fluid' | 'fabric' | 'stains' }
  | { readonly type: 'undoTear' };

/** Limits that change without a rebuild. The quality controller uses them. */
export interface SimBudget {
  readonly maxLiveParticles: number;
  readonly fabricIterations: number;
}

// ---------- output ----------

export interface FabricOutputs {
  /** Cells around (u) and along (v). */
  readonly cells: readonly [number, number];
  /** True when the v axis also closes on itself (the knot). */
  readonly closedV: boolean;
  /** Mean rest length in world units of one full trip along u and along v. */
  readonly uvWorldSize: readonly [number, number];
  /** Render vertices: (cells[0] + 1) * (cells[1] + 1). Seam vertices are duplicated. */
  readonly vertexCount: number;
  /** Uint32, two triangles per cell, static, front faces point away from the object. */
  readonly index: BufferAttribute;
  /** vec2, static, 0 to 1 on both axes. The uv of every fabric map. */
  readonly gridUv: BufferAttribute;
  /** vec4: position, and stretched area divided by rest area. */
  readonly position: BufferAttribute;
  /** vec4: unit outward normal, and damage from 0 to 1. */
  readonly normal: BufferAttribute;
  /** vec4: unit tangent along +u, and free-edge curl from 0 to 1. */
  readonly tangent: BufferAttribute;
  /** vec4: strain along u, strain along v, shear angle in radians, 0. */
  readonly strain: BufferAttribute;
  /** One texel per cell, RGBA8, linear filter. R: 1 alive, 0 torn away. G: damage. B, A: 0. */
  readonly cellMap: Texture;
  /** RGBA16F. Premultiplied pigment that is soaked into the fibres; A is the pigment amount, 0 to 1. */
  readonly stainMap: Texture;
  /** RGBA16F. Premultiplied colour of the wet film on top; A is the film thickness in world units. */
  readonly filmMap: Texture;
  /** RG16F. R: moisture in the fibres, 0 to 1. G: gloss of the wet film, 0 to 1. */
  readonly moistureMap: Texture;
}

/** Instanced data. When `drawArgs` is null, draw `count` instances instead. */
export interface InstancedOutputs {
  readonly maxCount: number;
  /** Always valid without drawArgs. With drawArgs it is only an estimate that lags a few frames. */
  readonly count: number;
  /** Five Uint32 for an indexed quad: 6, live instances, 0, 0, 0. */
  readonly drawArgs: IndirectStorageBufferAttribute | null;
}

export interface ParticleOutputs extends InstancedOutputs {
  /** vec4 per instance: centre, radius. Live particles come first. */
  readonly position: BufferAttribute;
  /** vec4 per instance: unit axis, and axis ratio. Above 1 is a rod along the axis, below 1 is a disc across it. */
  readonly axis: BufferAttribute;
  /** vec4 per instance: velocity, and the index into FLUID_IDS as a float. */
  readonly velocity: BufferAttribute;
}

/** Capsules between two points. */
export interface SegmentOutputs extends InstancedOutputs {
  /** vec4 per instance: first end, radius. */
  readonly a: BufferAttribute;
  /** vec4 per instance: second end, and a tag that each use defines below. */
  readonly b: BufferAttribute;
}

export interface ObjectFilmOutputs {
  /** RGBA8 volume. Premultiplied pigment and wetness on the object surface; A is the amount, 0 to 1. */
  readonly map: Data3DTexture | ExternalTexture;
  /** The volume covers this cube: from -halfExtent to +halfExtent on each axis. */
  readonly halfExtent: number;
}

export interface SimOutputs {
  /** Increases whenever any object below is replaced. The renderer then rebinds everything. */
  readonly generation: number;
  readonly tier: TierId;
  readonly fabric: FabricOutputs;
  readonly fluid: ParticleOutputs;
  /** Stretched fluid strings. The tag of `b` is the index into FLUID_IDS. */
  readonly strings: SegmentOutputs;
  /** Loose threads at torn edges. The tag of `b` is the opacity. */
  readonly threads: SegmentOutputs;
  readonly objectFilm: ObjectFilmOutputs;
}

// ---------- events, statistics, readback ----------

export interface PointerHit {
  readonly pointerId: number;
  readonly target: 'fabric' | 'object' | 'none';
  readonly position: Vec3;
  readonly normal: Vec3;
}

export interface SimGpuMs {
  readonly total: number;
  readonly fabric: number;
  readonly fluid: number;
  readonly coupling: number;
  readonly maps: number;
  readonly output: number;
}

export interface SimStats {
  readonly liveParticles: number;
  readonly tornCells: number;
  readonly ticksLastFrame: number;
  /** Milliseconds for one tick, or null when timestamps are not available. */
  readonly gpuMsPerTick: SimGpuMs | null;
}

export type SimErrorCode = 'device-lost' | 'out-of-memory' | 'shader' | 'unstable';
export interface SimError {
  readonly code: SimErrorCode;
  readonly message: string;
  /** True when the app must create the simulation again. */
  readonly fatal: boolean;
}

export interface SimEvents {
  /** Arrives one to three frames after the sample. */
  pointerHit: PointerHit;
  tear: { readonly cells: number; readonly position: Vec3 };
  /** How many tear strokes can be undone, 0 to 8. */
  undoDepth: number;
  /** About four times per second. */
  stats: SimStats;
  outputsChanged: SimOutputs;
  error: SimError;
}

/**
 * All results are tightly packed. For tests and tools, never for a frame. Maps with 8 bits per channel ('fabric.cellMap'
 * and 'objectFilm') come back as 0 to 1, and the 'fluid.*' sources hold the live particles only.
 */
export type ReadbackSource =
  | 'fabric.position' | 'fabric.normal' | 'fabric.strain' | 'fabric.cellMap'
  | 'fabric.stainMap' | 'fabric.filmMap' | 'fabric.moistureMap'
  | 'fluid.position' | 'fluid.axis' | 'fluid.velocity'
  /** vec4 per live particle: fabric side (-1 inside, 0 not near, 1 outside), on fabric, on object, mass share. */
  | 'fluid.contact'
  | 'objectFilm';

// ---------- the simulation ----------

export interface SimCapabilities {
  readonly tools: ReadonlySet<SimTool>;
  readonly tearing: boolean;
  readonly undoTear: boolean;
  readonly strings: boolean;
  readonly looseThreads: boolean;
}

export interface SimulationOptions {
  readonly context: GpuContext;
  readonly object: ObjectMeshData;
  readonly settings: Readonly<Settings>;
  readonly tier: TierId;
  readonly seed: number;
}

export interface Simulation {
  readonly kind: 'gpu' | 'cpu' | 'stub';
  readonly capabilities: SimCapabilities;
  readonly outputs: SimOutputs;
  readonly stats: SimStats;
  /** Position of the pour nozzle, or null when nothing is being poured. */
  readonly nozzle: { readonly position: Vec3; readonly fluid: FluidId } | null;

  /** Call with the full settings and the keys that changed. Cheap, and safe every frame. */
  applySettings(settings: Readonly<Settings>, changed: ReadonlySet<SettingKey>): void;
  setBudget(budget: SimBudget): void;
  dispatch(command: SimCommand): void;
  /** Encodes and submits all simulation work of this frame. Call once per frame, before rendering. */
  step(input: FrameInput): void;
  /** Swaps the object, keeps the tier, clears fluid, stains and tears. */
  loadObject(object: ObjectMeshData): Promise<void>;
  on<K extends keyof SimEvents>(event: K, listener: (payload: SimEvents[K]) => void): () => void;
  readback(source: ReadbackSource): Promise<Float32Array>;
  dispose(): void;
}

export type SimulationFactory = (options: SimulationOptions) => Promise<Simulation>;
```

### Buffer and texture rules

| Rule | Reason |
|---|---|
| The simulation creates and owns everything in `SimOutputs`; the renderer only reads it. | There is one writer for each resource. |
| On WebGPU, per-vertex and per-instance data are three.js `StorageBufferAttribute` or `StorageInstancedBufferAttribute` objects, and maps are `ExternalTexture` objects around a `GPUTexture`. On the stub and the CPU fallback they are ordinary attributes and `DataTexture` objects with `needsUpdate`. | The renderer code is the same for both. |
| The renderer binds attributes with `geometry.setAttribute(name, attribute)` and reads them with TSL `attribute(name, 'vec4')`. It does not use `storage()`. | This works on both backends. |
| Set `frustumCulled = false` on every mesh that uses these buffers. | Three.js cannot see bounds that are written on the GPU. |
| `position`, `normal`, `tangent` and `strain` have four components. Do not call `computeVertexNormals` or `computeBoundingSphere`. | The CPU copies are stale. |
| Textures have their wrap modes and filters set by the simulation: u repeats, and v repeats only when `closedV` is true. | The seam stays invisible. |
| `step` submits its own command buffer before `renderer.render` submits. | Queue order then guarantees that the renderer sees finished data. |

### What each setting reaches

`applySettings` receives every key; an implementation ignores keys whose `consumer` is `'render'` or `'app'`. The app shell turns `world.gravity`, `world.tiltX`, `world.tiltZ` and `world.timeScale` into `FrameInput.gravity` and `FrameInput.timeScale`. The app shell also handles `object.kind` through `loadObject` and `quality.tier` by creating a new simulation.

### Tool behaviour

| Tool | While held |
|---|---|
| `pour` | The simulation finds a nozzle position on the pointer ray from which a vertical drop meets the object at about `pour.height`, and emits `pour.fluid` there. |
| `grab` | `down` picks the front fabric point. The point then follows the pointer on the plane through the picked point that faces `cameraForward`. |
| `poke` | A ball of `tool.radius` pushes in along the pointer ray. |
| `cut` | Breaks every front-layer fabric edge that crosses the surface swept between two samples. |
| `blow` | A cone of air along the ray pushes fluid and fabric. |
| `wipe` | Removes particles, film and moisture under the brush and fades the stain. |

Every `down` of `grab` or `cut` opens one undo step. A step that tore nothing is dropped. Tilt and orbit are not simulation tools; they belong to the app shell.

## Stub simulation

`src/stub/index.ts` exports `createStubSimulation: SimulationFactory`. It runs on the CPU, works on both backends, and is chosen with the URL parameter `?sim=stub`. It exists so that rendering and UI can be finished and tested before the real simulation lands. It has no physics accuracy, but it must fill every field of `SimOutputs` with plausible and deterministic data.

| Area | Stub behaviour |
|---|---|
| Grid and tier | Always uses the `lite` grid and reports `tier: 'lite'`. |
| Fabric | A tube around `centreLine` at `radius + 0.012` for `tube`, and an ellipsoid-like sleeve around the mesh bounds for `sleeve`. |
| `grab` | Displaces vertices near the ray by a Gaussian falloff with a sharp peak toward the pointer, fills `strain`, and springs back on release. |
| `cut`, and `grab` beyond a displacement of 0.6 | Clears cells near the pointer in `cellMap`, sets damage and curl around them, spawns loose threads, and emits `tear` and `undoDepth`. `undoTear` restores the last step. |
| `pour` | Emits up to 4,096 ballistic particles that stick to the first surface point, slide down, and drop off. `axis` follows the velocity with a ratio of up to 3. |
| Strings | Links consecutive falling particles when `stringiness` is above 0.5. |
| Maps | Stamps soft discs into `stainMap`, `filmMap` and `moistureMap` at the hits and lets them dry by `dryingSpeed`. `objectFilm` gets a soft sphere below each hit where the fabric is open. |
| `poke`, `blow`, `wipe` | `poke` dents the fabric, `blow` adds velocity to particles, and `wipe` clears the maps near the hit. |
| Events | Sends every event in `SimEvents`. `error` is sent only when the URL has `simError=<code>`. |
| `gpuMsPerTick` | Null, or a constant from the URL parameter `simMs=<number>`, so that the quality controller can be tested. |
| `readback` | Returns the CPU arrays. |

The same sequence of `step` calls with the same seed gives the same arrays, bit for bit.

## Test hook

The app installs this object when the URL has `test=1`. All headless checks use it. With `test=1` the clock is manual from the start, and the seed is 1 unless `seed=<n>` is given.

```ts
// file: src/contracts/testHook.ts
import type { PointerPhase, Simulation } from './simulation';
import type { Settings, SettingsPatch } from './settings';

export interface ScreenPointer {
  readonly pointerId?: number;
  readonly phase: PointerPhase;
  /** Fraction of the canvas, from the top left corner: 0 to 1. */
  readonly x: number;
  readonly y: number;
}

/** 'tilt' and 'orbit' are handled by the app shell and never reach the simulation. */
export type UiTool = 'pour' | 'grab' | 'poke' | 'cut' | 'blow' | 'wipe' | 'tilt' | 'orbit';

export interface TestHook {
  /** Resolves after the first complete frame. */
  readonly ready: Promise<void>;
  readonly backend: 'webgpu' | 'webgl2';
  readonly adapter: { readonly vendor: string; readonly architecture: string; readonly isFallback: boolean };
  readonly simulation: Simulation;
  /** Console errors, uncaptured GPU errors and unhandled rejections since the page loaded. */
  readonly errors: readonly string[];
  getSettings(): Readonly<Settings>;
  patchSettings(patch: SettingsPatch): void;
  setTool(tool: UiTool): void;
  pointer(sample: ScreenPointer): void;
  setCamera(position: readonly [number, number, number], target: readonly [number, number, number]): void;
  /** Runs this many frames of 1/60 s, renders each one, and resolves when the GPU has finished. */
  advance(frames: number): Promise<void>;
  /** Mean GPU time of the render passes over the last 60 frames, in milliseconds. Null without timestamps. */
  renderGpuMs(): Promise<number | null>;
  /** The canvas without the interface, as a PNG data URL. */
  capture(): Promise<string>;
}

declare global {
  interface Window {
    __fluidFabric?: TestHook;
  }
}
```

### URL parameters

| Parameter | Effect |
|---|---|
| `test=1` | Installs `window.__fluidFabric`, starts with the manual clock, and hides nothing. |
| `sim=stub` | Uses the stub simulation. |
| `backend=webgl2` | Forces the fallback backend and the CPU simulation. |
| `tier=low`, `medium` or `high` | Overrides `quality.tier` without saving it. |
| `seed=<n>` | Sets the random seed. |
| `simError=<code>`, `simMs=<n>` | Stub only, as described above. |

## Who exports what

| Symbol | Type | File | Built in part |
|---|---|---|---|
| `createSimulation` | `SimulationFactory` | `src/sim/index.ts` | S2 |
| `createCpuSimulation` | `SimulationFactory` | `src/simCpu/index.ts` | S7 |
| `createStubSimulation` | `SimulationFactory` | `src/stub/index.ts` | C0 |
| `buildObject` | `BuildObject` | `src/geometry/index.ts` | C0 (knot only), S1 (all) |
| `buildWeaveTile` | `BuildWeaveTile` | `src/geometry/weaveTile.ts` | C0 (fishnet only), S1 (all) |
| `createGpuContext` | `(canvas: HTMLCanvasElement, forceWebgl2: boolean) => Promise<GpuContext>` | `src/app/gpuContext.ts` | C0 |
| `createStage` | `(context: GpuContext) => Stage` | `src/render/index.ts` | F1 |

```ts
// file: src/contracts/stage.ts
import type { PerspectiveCamera } from 'three/webgpu';
import type { ObjectMeshData } from './geometry';
import type { AssetSlot } from './persistence';
import type { SettingKey, Settings } from './settings';
import type { PointerHit, Simulation } from './simulation';
import type { WeaveTile } from './weave';

/** The renderer, as the app shell sees it. */
export interface Stage {
  readonly camera: PerspectiveCamera;
  /** Call after creation, after loadObject, and on every 'outputsChanged'. */
  bind(simulation: Simulation, object: ObjectMeshData): void;
  setWeaveTile(tile: WeaveTile): void;
  setAsset(slot: Exclude<AssetSlot, 'objectModel'>, image: ImageBitmap | null): void;
  applySettings(settings: Readonly<Settings>, changed: ReadonlySet<SettingKey>): void;
  /** Cursor ring and autofocus. Null hides the ring and lets go of the focus. A radius of 0 hides only the ring. */
  setPointerHit(hit: PointerHit | null, toolRadius: number): void;
  setResolution(width: number, height: number, pixelRatio: number, fluidScale: number): void;
  render(): void;
  /** GPU time of the render passes, or null without timestamps. */
  measure(): Promise<number | null>;
  dispose(): void;
}
```

The device must be requested with `timestamp-query` and `float32-filterable` only when the adapter offers them, and with default limits. No shader stage may use more than eight storage buffers, because eight is the default limit.
