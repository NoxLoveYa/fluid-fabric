// What the fabric shaders share: the settings as uniforms, the textures of the weave, and how each textile answers light.

import { Color, DataTexture, LinearFilter, RedFormat, RepeatWrapping, Vector2, Vector3, Vector4 } from 'three/webgpu';
import { texture, uniform, uniformArray } from 'three/tsl';
import { FLUID_IDS, type FabricType } from '../../contracts/settings';

/** How a textile looks, apart from its weave. */
export interface Textile {
  /** Roughness of one dry fibre surface at sheen 0 and at sheen 1. */
  readonly roughness: readonly [number, number];
  /** Strength of the highlight. 1 is ordinary plastic. */
  readonly specular: number;
  /** Strength and roughness of the soft light at grazing angles. */
  readonly fuzz: readonly [number, number];
  /** How dark the lower thread is where two threads cross. */
  readonly depth: number;
  /** Strength of the twist or of the fibres on the thread. */
  readonly fibre: number;
  /** Height of the threads as a share of a half circle. */
  readonly round: number;
  /** Drawn width of a thread over the width in the contract. Above 1, soft yarn fills the gaps around it. */
  readonly fullness: number;
  /** Share of the gaps that finer filaments cover, and how bright those are. */
  readonly veil: readonly [number, number];
  /** How far torn threads reach out beyond each other, as a share of a cell. */
  readonly fray: number;
}

export const TEXTILES: Readonly<Record<FabricType, Textile>> = {
  fishnet: { roughness: [0.52, 0.2], specular: 1, fuzz: [0.25, 0.5], depth: 0.25, fibre: 0.6, round: 1, fullness: 1, veil: [0, 1], fray: 0.62 },
  nylon: { roughness: [0.7, 0.5], specular: 0.6, fuzz: [0.22, 0.42], depth: 0.2, fibre: 0, round: 0.75, fullness: 1, veil: [0.66, 0.9], fray: 0.4 },
  lace: { roughness: [0.7, 0.35], specular: 0.55, fuzz: [0.25, 0.5], depth: 0.2, fibre: 0.3, round: 0.9, fullness: 0.95, veil: [0, 1], fray: 0.55 },
  knit: { roughness: [0.95, 0.6], specular: 0.5, fuzz: [1, 0.7], depth: 0.4, fibre: 0.4, round: 1, fullness: 1.4, veil: [0.97, 0.3], fray: 0.6 },
  latex: { roughness: [0.42, 0.22], specular: 1, fuzz: [0, 1], depth: 0, fibre: 0, round: 0, fullness: 1, veil: [0, 1], fray: 0.1 },
};

const NOISE_SIZE = 16;

/** Random values that repeat. Linear filtering makes them smooth. */
function noiseTexture(): DataTexture {
  const values = new Uint8Array(NOISE_SIZE ** 2);
  let state = 7;
  for (let i = 0; i < values.length; i++) {
    state = (state * 48271) % 2147483647;
    values[i] = state % 256;
  }
  const result = new DataTexture(values, NOISE_SIZE, NOISE_SIZE, RedFormat);
  result.wrapS = result.wrapT = RepeatWrapping;
  result.magFilter = result.minFilter = LinearFilter;
  result.needsUpdate = true;
  return result;
}

export function createFabricLook() {
  // One texel stands in until the first weave, so that the materials can be built.
  const empty = () => texture(new DataTexture(new Uint8Array(4), 1, 1));
  return {
    color: uniform(new Color()),
    thickness: uniform(0.1),
    sheerness: uniform(0),
    sheen: uniform(0),
    /** Repeats around and along. */
    cells: uniform(new Vector2(1, 1)),
    /** Size of one repeat in the scene, averaged over both axes. */
    netSize: uniform(0.1),
    /** Length of one trip around and along. */
    worldSize: uniform(new Vector2(1, 1)),
    /** Twists of a cord between two knots. */
    twists: uniform(8),
    steepness: uniform(2),
    /** Repeats of the noise around and along, for blotches of about 0.05 in the scene. */
    blotches: uniform(new Vector2(1, 1)),
    /** Colour of each fluid, and how strongly it absorbs light. */
    fluids: uniformArray<'vec4'>(FLUID_IDS.map(() => new Vector4()), 'vec4'),
    toLight: uniform(new Vector3(0, 1, 0)),
    /** Share of the light on the object that comes from the key light. */
    keyShare: uniform(0.5),
    /** Place on the grid and half size of the decal. */
    decalPlace: uniform(new Vector3(0, 0, 1)),
    tile: empty(),
    frame: empty(),
    coverage: empty(),
    noise: texture(noiseTexture()),
  };
}
export type FabricLook = ReturnType<typeof createFabricLook>;

/** Cells of the noise in one unit of its coordinates. */
export const NOISE_CELLS = NOISE_SIZE;
