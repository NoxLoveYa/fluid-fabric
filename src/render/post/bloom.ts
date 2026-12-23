// The glow around bright highlights: the picture gets halved step by step and is added up again on the way back, so the
// glow is wide and even, and nearly all of the work happens on small pictures.
//
// BloomNode of three.js blurs with up to 22 samples from half the size on, and lets everything above its limit through
// at once, which makes thin highlights flicker.

import { float, Fn, max, min, screenUV, texture, uniform, vec2, vec4 } from 'three/tsl';
import { Vector2, type Node, type Texture, type TextureNode, type WebGPURenderer } from 'three/webgpu';
import { fullScreen, pictureTarget } from './pass';

/** Sizes of the pictures: 1/4, 1/8 and so on. */
const LEVELS = 6;
/** Light below this stays as it is. The brightest place of the backdrop reaches 0.95. */
const THRESHOLD = 1.05;
/** The glow sets in over this range below and above the threshold. */
const KNEE = 0.25;
/** The sun in a mirror is so bright that a single pixel would fill the screen. */
const BRIGHTEST = 14;
/** How much of each level the next larger one takes over. Less than 1 keeps most of the glow close to its highlight. */
const WIDEN = 0.82;
/** What the levels add up to, so that a highlight keeps its light however many there are. */
const ALL_LEVELS = Array.from({ length: LEVELS }, (_, i) => WIDEN ** i).reduce((a, b) => a + b);

export interface Bloom {
  readonly texture: Texture;
  /** `width` and `height` are the size of the whole picture. */
  resize(width: number, height: number): void;
  render(renderer: WebGPURenderer): void;
  dispose(): void;
}

const brightness = (color: Node<'vec3'>) => max(color.r, max(color.g, color.b));

/** Only what is above the threshold, taken from 4 x 4 pixels. Single bright pixels count less, so that they do not flicker. */
function highlights(source: TextureNode, pixel: Node<'vec2'>): Node<'vec4'> {
  return Fn(() => {
    const sum = vec4(0).toVar();
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const color = min(source.sample(screenUV.add(pixel.mul(vec2(x, y)))).rgb, BRIGHTEST).toVar();
      const bright = brightness(color).toVar();
      const soft = bright.sub(THRESHOLD - KNEE).clamp(0, 2 * KNEE).toVar();
      const kept = max(soft.mul(soft).div(4 * KNEE), bright.sub(THRESHOLD)).div(max(bright, 1e-4));
      sum.addAssign(vec4(color.mul(kept), 1).div(bright.add(1)));
    }
    return vec4(sum.rgb.div(sum.a), 1);
  })();
}

/** 13 samples over 6 x 6 pixels, in five squares that overlap. */
function halved(source: Texture, pixel: Node<'vec2'>): Node<'vec4'> {
  const at = (x: number, y: number) => texture(source, screenUV.add(pixel.mul(vec2(x, y)))).level(float(0));
  const total = (places: readonly (readonly [number, number])[], weight: number) =>
    places.map(([x, y]) => at(x, y) as Node<'vec4'>).reduce((a, b) => a.add(b)).mul(weight);
  return total([[-1, -1], [1, -1], [-1, 1], [1, 1]], 0.125)
    .add(total([[0, 0]], 0.125))
    .add(total([[-2, -2], [2, -2], [-2, 2], [2, 2]], 0.03125))
    .add(total([[0, -2], [0, 2], [-2, 0], [2, 0]], 0.0625));
}

/** Nine samples in the shape of a tent, which leaves no squares when the picture is enlarged. */
export function enlarged(source: Texture, pixel: Node<'vec2'>): Node<'vec4'> {
  const at = (x: number, y: number, weight: number): Node<'vec4'> => texture(source, screenUV.add(pixel.mul(vec2(x, y)))).level(float(0)).mul(weight / 16);
  return [[-1, -1, 1], [0, -1, 2], [1, -1, 1], [-1, 0, 2], [0, 0, 4], [1, 0, 2], [-1, 1, 1], [0, 1, 2], [1, 1, 1]]
    .map(([x, y, weight]) => at(x!, y!, weight!)).reduce((a, b) => a.add(b));
}

export function createBloom(source: TextureNode): Bloom {
  const sizes = Array.from({ length: LEVELS + 1 }, () => uniform(new Vector2(1, 1)));
  const down = Array.from({ length: LEVELS }, (_, i) => pictureTarget(`bloom down ${i}`));
  const up = Array.from({ length: LEVELS - 1 }, (_, i) => pictureTarget(`bloom up ${i}`));
  const passes = down.map((target, i) =>
    fullScreen(i === 0 ? highlights(source, sizes[0]!) : halved(down[i - 1]!.texture, sizes[i]!), target));
  for (let i = LEVELS - 2; i >= 0; i--) {
    const below = i === LEVELS - 2 ? down[i + 1]! : up[i + 1]!;
    const sum = texture(down[i]!.texture, screenUV).add(enlarged(below.texture, sizes[i + 2]!).mul(WIDEN));
    passes.push(fullScreen(i === 0 ? sum.div(ALL_LEVELS) : sum, up[i]!));
  }
  return {
    texture: up[0]!.texture,
    resize(width, height) {
      sizes[0]!.value.set(1 / width, 1 / height);
      for (let i = 0; i < LEVELS; i++) {
        const [w, h] = [4, 4].map((step, axis) => Math.max(1, Math.round([width, height][axis]! / (step * 2 ** i)))) as [number, number];
        down[i]!.setSize(w, h);
        up[i]?.setSize(w, h);
        sizes[i + 1]!.value.set(1 / w, 1 / h);
      }
    },
    render(renderer) {
      for (const pass of passes) pass.render(renderer);
    },
    dispose() {
      for (const pass of passes) pass.dispose();
    },
  };
}
