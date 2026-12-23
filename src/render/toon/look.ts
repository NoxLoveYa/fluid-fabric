// The drawn style: which tones a surface can have, the colour of shadows and lines, and how wide a line is.

import { Color, Vector3, Vector4, type Node } from 'three/webgpu';
import { dot, float, fwidth, max, min, mix, smoothstep, uniform, vec3 } from 'three/tsl';
import type { Settings } from '../../contracts/settings';
import type { Rig } from '../scene/rigs';

type Float = Node<'float'>;
type Vec3 = Node<'vec3'>;

/** Where one tone ends and the next begins, for 2 to 5 tones. 1 faces the light, 0.5 is turned sideways to it, 0 away. */
const EDGES: Readonly<Record<number, readonly number[]>> = {
  2: [0.54], 3: [0.58, 0.3], 4: [0.68, 0.46, 0.24], 5: [0.76, 0.58, 0.4, 0.2],
};
/** How deep the last tone is. With more tones there is room for a deeper one. */
const DEPTH: Readonly<Record<number, number>> = { 2: 1, 3: 1.75, 4: 2.05, 5: 2.3 };
/** What one step into the shadow does to white, before the light of the environment. It turns towards violet. */
const SHADOW = [0.47, 0.37, 0.62] as const;
/** Width of the bright edge of fluid and of its lighter rim, as shares of the height of the picture. */
const [EDGE, BELT] = [3.4 / 1080, 9 / 1080];
/** Width of a line for the setting at 1, as a share of the height of the picture. */
const WIDEST = 7.2 / 1080;

export function createToonLook() {
  return {
    edges: uniform(new Vector4()),
    /** Depth of one tone below the one before. */
    step: uniform(1),
    /** Light on a surface that faces the key light, where 1 shows the colour of the setting. */
    lit: uniform(new Vector3(1, 1, 1)),
    shadow: uniform(new Vector3(...SHADOW)),
    rim: uniform(new Vector3(1, 1, 1)),
    /** Colour of the key light, to take it out of what the light nodes deliver. */
    key: uniform(new Vector3(1, 1, 1)),
    toLight: uniform(new Vector3(0, 1, 0)),
    ink: uniform(new Color()),
    /** Width of a line in pixels. */
    line: uniform(0),
    /** 1 for an object with hard edges. Around the parts of a round one the outline is all it needs. */
    creases: uniform(0),
    /** Widths of the bright edge and of the lighter rim of fluid, in pixels. */
    edge: uniform(1),
    belt: uniform(1),
  };
}
export type ToonLook = ReturnType<typeof createToonLook>;

const hueOf = (rgb: readonly [number, number, number], strength: number) => {
  const peak = Math.max(...rgb, 1e-4);
  return rgb.map((value) => 1 - strength + (strength * value) / peak) as [number, number, number];
};

export function setToonLook(look: ToonLook, settings: Readonly<Settings>, rig: Rig, toLight: readonly [number, number, number], height: number): void {
  const bands = Math.min(5, Math.max(2, Math.round(settings['style.bands'])));
  const edges = EDGES[bands]!;
  look.edges.value.set(edges[0]!, edges[1] ?? -9, edges[2] ?? -9, edges[3] ?? -9);
  look.step.value = DEPTH[bands]! / (bands - 1);

  const [key, soft] = [settings['light.key'], settings['light.intensity']];
  // The defaults give exactly 1, so that a colour looks as it was chosen. The root keeps strong light from bleaching it.
  const power = Math.sqrt(0.6 * (key / 2) + 0.4 * soft);
  look.lit.value.set(...hueOf(rig.key.color, 0.35)).multiplyScalar(power);
  const [glow] = rig.backdrop.glows;
  const glows = Math.max(...glow.color) > 0;
  const fill = Math.min(1.25, Math.max(0.55, Math.sqrt((soft + 0.15) / Math.max(0.15, 0.575 * key))));
  const cast = hueOf(glows ? glow.color : rig.backdrop.fill, 0.3);
  look.shadow.value.set(...SHADOW).multiply(new Vector3(...cast)).multiplyScalar(fill);
  look.rim.value.set(...hueOf(glows ? glow.color : [1, 0.98, 0.95], 0.8)).multiplyScalar(power);
  look.key.value.set(...rig.key.color).multiplyScalar(key);
  look.toLight.value.set(...toLight);
  look.ink.value.set(settings['style.outlineColor']);
  setToonLine(look, settings, height);
}

/** A line has the same share of the picture at every resolution. */
export function setToonLine(look: ToonLook, settings: Readonly<Settings>, height: number): void {
  look.line.value = settings['style.outline'] * WIDEST * height;
  look.edge.value = EDGE * height;
  look.belt.value = BELT * height;
}

/** 1 above the edge, 0 below, with a border that is one pixel wide. */
export const crisp = (value: Float, edge: Float | number): Float => {
  const wide = max(fwidth(value), 1e-5).mul(0.7).toVar();
  return smoothstep(wide.negate(), wide, value.sub(edge));
};

/** Share of the key light that arrives, from what the light nodes deliver. */
export const arrives = (look: ToonLook, keyLight: Vec3): Float =>
  crisp(dot(keyLight, vec3(1)).div(max(dot(look.key, vec3(1)), 1e-3)), 0.5);

/**
 * How many steps a place lies in the shadow. `turned` is 1 towards the light and 0 away from it, `reached` is 0 where
 * something else throws its shadow. `cut` finds the edge, for places where derivatives are not allowed.
 */
export function stepsDown(look: ToonLook, turned: Float, reached: Float, cut: (value: Float, edge: Float) => Float = crisp): Float {
  const below = (['x', 'y', 'z', 'w'] as const).map((k) => cut(turned, look.edges[k] as Float).oneMinus());
  return max(below[0]!, reached.oneMinus()).add(below[1]!).add(below[2]!).add(below[3]!).mul(look.step);
}

/** The colour of a surface that many steps down. A shadow keeps the colour strong and turns it towards violet. Yellow would turn brown, so it goes to orange. */
export function toned(look: ToonLook, color: Vec3, down: Float): Vec3 {
  const bright = dot(color, vec3(0.2126, 0.7152, 0.0722));
  const warm = min(color.r, color.g).sub(color.b).div(max(color.r, color.g).max(1e-3)).mul(1.3).clamp(0, 1);
  const shade = look.shadow.mul(vec3(warm.mul(0.62).add(1), 1, 1)).pow(vec3(down));
  return color.mul(look.lit).mul(shade).add(vec3(0.1, 0.02, 0.2).mul(bright.mul(down.min(1)).mul(0.22)));
}

/** Lighter, but not grey. */
export const lifted = (color: Vec3, share: Float | number): Vec3 => mix(color, vec3(1), share as number);

export const turnedTo = (look: ToonLook, normal: Vec3): Float => dot(normal, look.toLight).mul(0.5).add(0.5);

/** A white shape on a glossy surface, with a border as hard as any other. `sharp` is 0 for a wide one. */
export function highlight(look: ToonLook, normal: Vec3, toEye: Vec3, sharp: Float): Float {
  return crisp(dot(normal, look.toLight.add(toEye).normalize()), mix(float(0.972), float(0.988), sharp));
}

/** White that carries more light than the screen can show, for the bloom. Its border has none, so it stays smooth. */
export const glint = (shape: Float): Vec3 => vec3(shape.pow(4).mul(1.05).add(1));
