// Eleven finished looks, the last three in the toon style. Each has a colour story of its own, and colours all four fluids, so that switching the fluid
// stays inside the story. Colours are always written out, also where they equal a default, so that a changed default
// cannot repaint a preset.

import type { Preset } from '../contracts/persistence';
import { FABRIC_TYPE_PATCH, FLUID_IDS, type FluidId, type HexColor, type Settings, type SettingsPatch } from '../contracts/settings';

type Colours = Readonly<Record<FluidId, HexColor>>;
const fluids = (pour: FluidId, colours: Colours): SettingsPatch => ({
  'pour.fluid': pour,
  ...Object.fromEntries(FLUID_IDS.map((id) => [`fluid.${id}.color`, colours[id]])),
});
const background = (mode: Settings['background.mode'], a: HexColor, b: HexColor): SettingsPatch =>
  ({ 'background.mode': mode, 'background.colorA': a, 'background.colorB': b });

export const PRESETS: readonly Preset[] = [
  {
    // Orange wall, white porcelain, black net, and one deep blue that owns the picture.
    id: 'late-ultramarine', name: 'Late Ultramarine',
    patch: {
      ...FABRIC_TYPE_PATCH.fishnet,
      ...fluids('ink', { ink: '#1b2fd8', water: '#d3e4ff', glue: '#fff3dc', jelly: '#2f6bff' }),
      'fluid.ink.gloss': 1, 'fluid.ink.transparency': 0.2, 'fluid.ink.stainStrength': 0.92,
      'fabric.type': 'fishnet', 'fabric.color': '#0c0b10', 'fabric.netSize': 0.09,
      'object.kind': 'knot', 'object.color': '#f4eee4', 'object.roughness': 0.24, 'object.metalness': 0, 'object.clearcoat': 0.8,
      ...background('gradient', '#f3a56b', '#dc6f34'),
      'light.environment': 'studio', 'light.intensity': 1.05, 'light.rotation': 0, 'light.key': 2.3,
      'post.exposure': 0, 'post.toneMapping': 'neutral', 'post.bloom': 0.12, 'post.grain': 0.05, 'post.vignette': 0.15,
    },
  },
  {
    // The bottom of a rock pool: ivory lace on a glazed green stone, and clear water that beads and clings.
    id: 'tide-pool', name: 'Tide Pool',
    patch: {
      ...FABRIC_TYPE_PATCH.lace,
      ...fluids('water', { ink: '#0b5d8f', water: '#8df0e6', glue: '#e9f4d8', jelly: '#28c3a6' }),
      'fluid.water.transparency': 0.9, 'fluid.water.surfaceTension': 0.95, 'fluid.water.viscosity': 0.16, 'fluid.water.stickiness': 0.6,
      'pour.radius': 0.036, 'pour.height': 0.5,
      'fabric.type': 'lace', 'fabric.color': '#f3efdf', 'fabric.sheerness': 0.2,
      'object.kind': 'sphere', 'object.color': '#0c8c84', 'object.roughness': 0.2, 'object.metalness': 0, 'object.clearcoat': 1,
      ...background('gradient', '#1c6a70', '#06303a'),
      'light.environment': 'softbox', 'light.intensity': 1.25, 'light.rotation': 20, 'light.key': 2.6,
      'post.exposure': 0.1, 'post.toneMapping': 'neutral', 'post.bloom': 0.3, 'post.grain': 0.04, 'post.vignette': 0.3,
    },
  },
  {
    // Breakfast: sky blue wool on a white vase, yolk that hangs in strings, and an eggshell wall.
    id: 'soft-boiled', name: 'Soft Boiled',
    patch: {
      ...FABRIC_TYPE_PATCH.knit,
      ...fluids('glue', { ink: '#e2571c', water: '#e6f3fb', glue: '#ffa800', jelly: '#ff8a3c' }),
      'fluid.glue.viscosity': 0.68, 'fluid.glue.gloss': 0.95, 'fluid.glue.transparency': 0.22, 'pour.radius': 0.036, 'pour.speed': 0.9,
      'fabric.type': 'knit', 'fabric.color': '#4d9fd0', 'fabric.netSize': 0.06, 'fabric.sheerness': 0,
      'object.kind': 'vase', 'object.color': '#dcecf5', 'object.roughness': 0.3, 'object.metalness': 0, 'object.clearcoat': 0.7,
      ...background('gradient', '#f7f0df', '#dccfb2'),
      'light.environment': 'softbox', 'light.intensity': 1.1, 'light.rotation': 330, 'light.key': 2,
      'post.exposure': 0.05, 'post.toneMapping': 'neutral', 'post.bloom': 0.1, 'post.grain': 0.03, 'post.vignette': 0.1,
    },
  },
  {
    // A balloon in hot pink rubber, mint paper, and lemon jelly that bounces off.
    id: 'party-trick', name: 'Party Trick',
    patch: {
      ...FABRIC_TYPE_PATCH.latex,
      ...fluids('jelly', { ink: '#0a8f7a', water: '#e4fff4', glue: '#fff6c9', jelly: '#ffd21a' }),
      'fluid.jelly.elasticity': 0.95, 'fluid.jelly.transparency': 0.22, 'pour.radius': 0.03,
      'fabric.type': 'latex', 'fabric.color': '#f52e83', 'fabric.sheen': 1, 'fabric.sheerness': 0.3,
      'object.kind': 'balloonDog', 'object.color': '#ffd0e2', 'object.roughness': 0.3, 'object.metalness': 0, 'object.clearcoat': 0.6,
      ...background('gradient', '#bdeed6', '#7fd3b4'),
      'light.environment': 'studio', 'light.intensity': 1.15, 'light.rotation': 40, 'light.key': 2.4,
      'post.exposure': 0.1, 'post.toneMapping': 'neutral', 'post.bloom': 0.15, 'post.grain': 0.02, 'post.vignette': 0.08,
    },
  },
  {
    // Gold on plum: a dark glaze behind nylon as thin as smoke, and honey that takes its time.
    id: 'slow-honey', name: 'Slow Honey',
    patch: {
      ...FABRIC_TYPE_PATCH.nylon,
      ...fluids('glue', { ink: '#7a2a06', water: '#ffe6bd', glue: '#f7a300', jelly: '#e0620a' }),
      'fluid.glue.viscosity': 0.88, 'fluid.glue.transparency': 0.58, 'fluid.glue.gloss': 1, 'fluid.glue.stringiness': 1,
      'pour.radius': 0.03, 'pour.speed': 0.7,
      'fabric.type': 'nylon', 'fabric.color': '#1d0a18', 'fabric.sheerness': 0.8, 'fabric.sheen': 0.7,
      'object.kind': 'statue', 'object.color': '#a83a78', 'object.roughness': 0.2, 'object.metalness': 0, 'object.clearcoat': 1,
      ...background('gradient', '#5e2347', '#2a0d20'),
      'light.environment': 'softbox', 'light.intensity': 1.25, 'light.rotation': 0, 'light.key': 2.6,
      'post.exposure': 0.1, 'post.toneMapping': 'neutral', 'post.bloom': 0.2, 'post.grain': 0.06, 'post.vignette': 0.25,
    },
  },
  {
    // No colour at all: black ink soaks into white nylon, in window light.
    id: 'inkblot', name: 'Inkblot',
    patch: {
      ...FABRIC_TYPE_PATCH.nylon,
      ...fluids('ink', { ink: '#0d0d10', water: '#eef1f3', glue: '#ffffff', jelly: '#55565c' }),
      'fluid.ink.viscosity': 0.08, 'fluid.ink.stainStrength': 1, 'fluid.ink.transparency': 0.08, 'fluid.ink.dryingSpeed': 0.35,
      'fabric.type': 'nylon', 'fabric.color': '#fdfdfb', 'fabric.sheerness': 0.35, 'fabric.sheen': 0.3,
      'object.kind': 'sphere', 'object.color': '#d9d9d6', 'object.roughness': 0.7, 'object.metalness': 0, 'object.clearcoat': 0,
      ...background('solid', '#b9bbbc', '#a2a4a6'),
      'light.environment': 'gallery', 'light.intensity': 0.9, 'light.rotation': 0, 'light.key': 2.6,
      'post.exposure': 0, 'post.toneMapping': 'neutral', 'post.bloom': 0.05, 'post.grain': 0.14, 'post.vignette': 0.15,
    },
  },
  {
    // A wet street at night: chrome, one orange net, rain.
    id: 'rain-on-chrome', name: 'Rain on Chrome',
    patch: {
      ...FABRIC_TYPE_PATCH.fishnet,
      ...fluids('water', { ink: '#1a4bff', water: '#a9d8ff', glue: '#ffe9dc', jelly: '#ff6a1f' }),
      'fluid.water.surfaceTension': 0.9, 'fluid.water.viscosity': 0.1, 'fluid.water.stickiness': 0.5,
      'pour.radius': 0.032, 'pour.speed': 1.9, 'pour.height': 0.7,
      'fabric.type': 'fishnet', 'fabric.color': '#ff7a1f', 'fabric.netSize': 0.12, 'fabric.threadThickness': 0.11, 'fabric.sheen': 0.6,
      'object.kind': 'knot', 'object.color': '#cfd9e6', 'object.roughness': 0.22, 'object.metalness': 1, 'object.clearcoat': 0.3,
      ...background('grid', '#3a5078', '#86a6da'),
      'light.environment': 'night', 'light.intensity': 1.9, 'light.rotation': 0, 'light.key': 3.4,
      'post.exposure': 0.2, 'post.toneMapping': 'neutral', 'post.bloom': 0.16, 'post.grain': 0.08, 'post.vignette': 0.35,
    },
  },
  {
    // Cherry, deeper cherry and blush. Only the black lace holds it together.
    id: 'cherry-cordial', name: 'Cherry Cordial',
    patch: {
      ...FABRIC_TYPE_PATCH.lace,
      ...fluids('jelly', { ink: '#5c0014', water: '#ffd9dc', glue: '#ffe3d6', jelly: '#ff1238' }),
      'fluid.jelly.transparency': 0.54, 'fluid.jelly.gloss': 1, 'fluid.jelly.elasticity': 0.7, 'pour.radius': 0.032,
      'fabric.type': 'lace', 'fabric.color': '#16070a', 'fabric.netSize': 0.14, 'fabric.sheerness': 0.1,
      'object.kind': 'vase', 'object.color': '#d3142f', 'object.roughness': 0.26, 'object.metalness': 0, 'object.clearcoat': 0.7,
      ...background('gradient', '#ffc2cb', '#ee8496'),
      'light.environment': 'softbox', 'light.intensity': 1.05, 'light.rotation': 0, 'light.key': 2.2,
      'post.exposure': 0.05, 'post.toneMapping': 'neutral', 'post.bloom': 0.2, 'post.grain': 0.05, 'post.vignette': 0.2,
    },
  },
  {
    // The cover of a Sunday comic: lemon paper with orange dots, a turquoise statue, magenta ink.
    id: 'sunday-comic', name: 'Sunday Comic',
    patch: {
      ...FABRIC_TYPE_PATCH.fishnet,
      ...fluids('ink', { ink: '#ff1f8f', water: '#c4f4ff', glue: '#fff8e0', jelly: '#ff4f3a' }),
      'fluid.ink.gloss': 1, 'fluid.ink.transparency': 0.1, 'pour.radius': 0.03,
      'fabric.type': 'fishnet', 'fabric.color': '#15101f', 'fabric.netSize': 0.1, 'fabric.threadThickness': 0.09,
      'object.kind': 'statue', 'object.color': '#12c4c9', 'object.roughness': 0.3, 'object.metalness': 0, 'object.clearcoat': 0.8,
      ...background('halftone', '#ffdf2b', '#ff9d1c'),
      'style.mode': 'toon', 'style.bands': 3, 'style.outline': 0.6, 'style.outlineColor': '#17101f',
      'light.environment': 'studio', 'light.intensity': 1, 'light.rotation': 0, 'light.key': 2.3,
      'post.exposure': 0, 'post.toneMapping': 'neutral', 'post.bloom': 0, 'post.grain': 0, 'post.vignette': 0,
    },
  },
  {
    // The last lap: violet streaks, a knot in hot red latex, lime jelly.
    id: 'last-lap', name: 'Last Lap',
    patch: {
      ...FABRIC_TYPE_PATCH.latex,
      ...fluids('jelly', { ink: '#1f1147', water: '#dcd4ff', glue: '#fff4d6', jelly: '#b6ff1f' }),
      'fluid.jelly.transparency': 0.4, 'fluid.jelly.elasticity': 0.9, 'pour.radius': 0.032,
      'fabric.type': 'latex', 'fabric.color': '#ff2d4d', 'fabric.sheen': 1,
      'object.kind': 'knot', 'object.color': '#f7f2ff', 'object.roughness': 0.25, 'object.metalness': 0, 'object.clearcoat': 1,
      ...background('speedLines', '#6b35ff', '#3411a8'),
      'style.mode': 'toon', 'style.bands': 3, 'style.outline': 0.65, 'style.outlineColor': '#160830',
      'light.environment': 'studio', 'light.intensity': 1, 'light.rotation': 0, 'light.key': 2.4,
      'post.exposure': 0, 'post.toneMapping': 'neutral', 'post.bloom': 0.1, 'post.grain': 0, 'post.vignette': 0.1,
    },
  },
  {
    // A summer film on a clear day: sky, a coral vase in a wide white net, and water with white shapes.
    id: 'summer-episode', name: 'Summer Episode',
    patch: {
      ...FABRIC_TYPE_PATCH.fishnet,
      ...fluids('water', { ink: '#0d3fae', water: '#7fdcff', glue: '#fffbe9', jelly: '#ffb01f' }),
      'fluid.water.transparency': 0.88, 'fluid.water.viscosity': 0.12, 'fluid.water.stickiness': 0.5, 'pour.radius': 0.038,
      'fabric.type': 'fishnet', 'fabric.color': '#ffffff', 'fabric.netSize': 0.16, 'fabric.threadThickness': 0.12,
      'object.kind': 'vase', 'object.color': '#ff5a4a', 'object.roughness': 0.35, 'object.metalness': 0, 'object.clearcoat': 0.6,
      ...background('gradient', '#c8f1ff', '#5abcff'),
      'style.mode': 'toon', 'style.bands': 2, 'style.outline': 0.6, 'style.outlineColor': '#101a45',
      'light.environment': 'softbox', 'light.intensity': 1.05, 'light.rotation': 330, 'light.key': 2.3,
      'post.exposure': 0, 'post.toneMapping': 'neutral', 'post.bloom': 0.1, 'post.grain': 0, 'post.vignette': 0,
    },
  },
];
