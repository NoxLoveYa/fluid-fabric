// How the schema is presented: order, short labels, and small groups inside a section. A setting that is missing here
// still gets its control, at the end of its section and with the label of the schema.

import {
  FLUID_IDS, SETTINGS_SCHEMA, type FluidId, type FluidParams, type SettingGroup, type SettingKey, type Settings,
} from '../../contracts/settings';

export interface Block {
  readonly title?: string;
  readonly keys: readonly SettingKey[];
  /** The block is there only while this is true. */
  readonly when?: (settings: Readonly<Settings>) => boolean;
}
export interface Section {
  readonly group: SettingGroup;
  readonly title: string;
  readonly blocks: readonly Block[];
}

const fluidKeys = (id: FluidId, ...params: (keyof FluidParams)[]) => params.map((param) => `fluid.${id}.${param}` as const);
const isFluid = (id: FluidId) => (settings: Readonly<Settings>) => settings['pour.fluid'] === id;
const fluidBlocks = (id: FluidId): Block[] => [
  { keys: fluidKeys(id, 'color', 'transparency', 'gloss'), when: isFluid(id) },
  {
    title: 'Flow', when: isFluid(id),
    keys: fluidKeys(id, 'viscosity', 'stickiness', 'stringiness', 'elasticity', 'surfaceTension', 'density'),
  },
  { title: 'On the fabric', keys: fluidKeys(id, 'stainStrength', 'dryingSpeed'), when: isFluid(id) },
];
const decalBlocks = (on: 'object' | 'fabric', title: string): Block[] => [
  { title, keys: [`decal.${on}.pattern`] },
  {
    keys: (['color', 'scale', 'rotation', 'u', 'v', 'opacity'] as const).map((part) => `decal.${on}.${part}` as const),
    when: (settings) => settings[`decal.${on}.pattern`] !== 'none',
  },
];

/** What changes the picture most comes first. */
const LAYOUT: readonly Section[] = [
  { group: 'fluid', title: 'Fluid', blocks: [{ keys: ['pour.fluid'] }, ...FLUID_IDS.flatMap(fluidBlocks)] },
  {
    group: 'fabric', title: 'Fabric', blocks: [
      { keys: ['fabric.type', 'fabric.color'] },
      { title: 'Weave', keys: ['fabric.netSize', 'fabric.threadThickness', 'fabric.sheerness', 'fabric.sheen'] },
      { title: 'Give', keys: ['fabric.stretch', 'fabric.tearStrength'] },
    ],
  },
  {
    group: 'object', title: 'Object', blocks: [
      { keys: ['object.kind', 'object.color'] },
      { title: 'Finish', keys: ['object.roughness', 'object.metalness', 'object.clearcoat'] },
    ],
  },
  {
    group: 'background', title: 'Background', blocks: [
      { keys: ['background.mode', 'background.colorA'] },
      { keys: ['background.colorB'], when: (settings) => !['solid', 'image'].includes(settings['background.mode']) },
    ],
  },
  {
    group: 'style', title: 'Style', blocks: [
      { keys: ['style.mode'] },
      { keys: ['style.bands', 'style.outline', 'style.outlineColor'], when: (settings) => settings['style.mode'] === 'toon' },
    ],
  },
  {
    group: 'light', title: 'Light',
    blocks: [{ keys: ['light.environment', 'light.intensity', 'light.rotation', 'light.key'] }],
  },
  { group: 'pour', title: 'Pouring', blocks: [{ keys: ['pour.radius', 'pour.speed', 'pour.height'] }] },
  { group: 'tool', title: 'Tools', blocks: [{ keys: ['tool.radius', 'tool.strength'] }] },
  { group: 'decal', title: 'Decals', blocks: [...decalBlocks('object', 'On the object'), ...decalBlocks('fabric', 'On the fabric')] },
  {
    group: 'post', title: 'Camera effects', blocks: [
      { keys: ['post.exposure', 'post.bloom', 'post.depthOfField', 'post.vignette', 'post.grain'] },
      { title: 'Tone', keys: ['post.toneMapping'] },
    ],
  },
  {
    group: 'world', title: 'Gravity and time',
    blocks: [{ keys: ['world.timeScale', 'world.gravity', 'world.tiltX', 'world.tiltZ'] }],
  },
  { group: 'quality', title: 'Quality', blocks: [{ keys: ['quality.tier'] }] },
];

/** The layout, completed with every setting that it does not name. */
export function sections(schema: Readonly<Record<string, { readonly group: SettingGroup }>> = SETTINGS_SCHEMA): Section[] {
  const placed = new Set<string>(LAYOUT.flatMap(({ blocks }) => blocks.flatMap(({ keys }) => keys)));
  const rest = Object.keys(schema).filter((key) => !placed.has(key)) as SettingKey[];
  const groups = new Set([...LAYOUT.map(({ group }) => group), ...rest.map((key) => schema[key]!.group)]);
  return [...groups].map((group) => {
    const known = LAYOUT.find((section) => section.group === group);
    const keys = rest.filter((key) => schema[key]!.group === group);
    const blocks = [...(known?.blocks ?? []), ...(keys.length > 0 ? [{ keys }] : [])];
    return { group, title: known?.title ?? group, blocks };
  });
}

const LABELS: Readonly<Record<string, string>> = {
  elasticity: 'Bounce', surfaceTension: 'Tension', stainStrength: 'Staining', dryingSpeed: 'Drying',
  'pour.radius': 'Thickness', 'pour.speed': 'Speed', 'pour.height': 'Height',
  'fabric.threadThickness': 'Thread', 'fabric.tearStrength': 'Strength',
  'decal.color': 'Colour', 'decal.u': 'Around', 'decal.v': 'Height', 'decal.scale': 'Size', 'decal.rotation': 'Angle',
  'decal.opacity': 'Opacity', 'decal.fabric.v': 'Along',
  'light.intensity': 'Ambient', 'light.rotation': 'Angle',
  'background.colorA': 'Colour', 'background.colorB': 'Second',
  'post.exposure': 'Exposure', 'post.depthOfField': 'Focus blur',
  'tool.radius': 'Size', 'tool.strength': 'Strength',
  'world.gravity': 'Gravity', 'world.tiltX': 'Tilt forward', 'world.tiltZ': 'Tilt sideways',
};

/** Short, because the section and the block already say what it belongs to. Units in brackets are left out. */
export function labelOf(key: SettingKey): string {
  const parts = key.split('.');
  const last = parts.at(-1)!;
  return LABELS[key] ?? LABELS[`${parts[0]}.${last}`] ?? (parts[0] === 'fluid' ? LABELS[last] : undefined)
    ?? SETTINGS_SCHEMA[key].label.replace(/ \(.*\)$/, '');
}

export const unitOf = (key: SettingKey) => (SETTINGS_SCHEMA[key].label.endsWith('(degrees)') ? '°' : '');

const OPTION_LABELS: Readonly<Record<string, string>> = {
  balloonDog: 'Balloon dog', agx: 'AgX', aces: 'ACES', image: 'Image', upload: 'Your model', speedLines: 'Speed lines',
};
export const optionLabel = (option: string) => OPTION_LABELS[option] ?? option[0]!.toUpperCase() + option.slice(1);

/** Under a picture there is less room. */
const TILE_LABELS: Readonly<Record<string, string>> = { balloonDog: 'Balloon', upload: 'Yours' };
export const tileLabel = (option: string) => TILE_LABELS[option] ?? optionLabel(option);

/** Options that are left out. Empty since the library asks for the file that an option needs. */
export const NEEDS_FILE: ReadonlySet<string> = new Set();
