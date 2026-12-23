// The glow around bright highlights: a small picture of the highlights, its smaller and smaller copies, and one pass
// that adds them up.
//
// BloomNode of three.js needs 12 passes. Each one is sent to the GPU alone, which costs far more time than its work. It
// also lets everything above its limit through at once, which makes thin highlights flicker.

import { LinearMipmapLinearFilter, Vector2, type Node, type RenderTarget, type Texture, type TextureNode, type WebGPURenderer } from 'three/webgpu';
import { float, Fn, int, max, min, screenUV, texture, uniform, vec2, vec4 } from 'three/tsl';
import { fullScreen, pictureTarget } from './pass';

/** The copies have 1/4 of the size of the picture, 1/8 and so on. */
const LEVELS = 6;
const SHRINK = 4;
/** Light below this stays as it is: the backdrop, which reaches 0.95, and white lacquer in full light. If that glows, a black net on it turns grey. */
const THRESHOLD = 1.9;
/** The glow sets in over this range below and above the threshold. */
const KNEE = 0.25;
/** The sun in a mirror is so bright that a single pixel would fill the screen. */
const BRIGHTEST = 14;
/** Weight of each copy next to the one before. Less than 1 keeps most of the glow close to its highlight. */
const WIDEN = 0.82;
const weights = Array.from({ length: LEVELS }, (_, i) => WIDEN ** i);

export interface Bloom {
  readonly texture: Texture;
  /** `width` and `height` are the size of the whole picture. */
  resize(width: number, height: number): void;
  render(renderer: WebGPURenderer): void;
  dispose(): void;
}

/** Only what is above the threshold, taken from 4 x 4 pixels. Single bright pixels count less, so that they do not flicker. */
function highlights(source: TextureNode, pixel: Node<'vec2'>): Node<'vec4'> {
  return Fn(() => {
    const sum = vec4(0).toVar();
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const color = min(source.sample(screenUV.add(pixel.mul(vec2(x, y)))).rgb, BRIGHTEST).toVar();
      const bright = max(color.r, max(color.g, color.b)).toVar();
      const soft = bright.sub(THRESHOLD - KNEE).clamp(0, 2 * KNEE).toVar();
      const kept = max(soft.mul(soft).div(4 * KNEE), bright.sub(THRESHOLD)).div(max(bright, 1e-4));
      sum.addAssign(vec4(color.mul(kept), 1).div(bright.add(1)));
    }
    return vec4(sum.rgb.div(sum.a), 1);
  })();
}

/** A small copy without its squares: a cubic curve over 4 x 4 texels, read with four samples. */
function smoothly(source: TextureNode, level: number): Node<'vec3'> {
  const size = vec2(source.size(int(level)) as unknown as Node<'vec2'>).toVar();
  const at = screenUV.mul(size).sub(0.5).toVar();
  const f = at.fract().toVar();
  const [f2, f3] = [f.mul(f), f.mul(f).mul(f)];
  const second = f3.mul(3).sub(f2.mul(6)).add(4).div(6);
  const fourth = f3.div(6).toVar();
  const right = f3.mul(-3).add(f2.mul(3)).add(f.mul(3)).add(1).div(6).add(fourth).toVar();
  const left = right.oneMinus().toVar();
  const from = at.floor().add(0.5);
  const near = from.add(second.div(left)).sub(1).div(size).toVar();
  const far = from.add(fourth.div(right)).add(1).div(size).toVar();
  const tap = (x: Node<'float'>, y: Node<'float'>) => source.sample(vec2(x, y)).level(float(level)).rgb;
  return tap(near.x, near.y).mul(left.x.mul(left.y)).add(tap(far.x, near.y).mul(right.x.mul(left.y)))
    .add(tap(near.x, far.y).mul(left.x.mul(right.y))).add(tap(far.x, far.y).mul(right.x.mul(right.y)));
}

export function createBloom(source: TextureNode): Bloom {
  const pixel = uniform(new Vector2(1, 1));
  const small = pictureTarget('bloom highlights');
  small.texture.generateMipmaps = true;
  small.texture.minFilter = LinearMipmapLinearFilter;
  const copies = texture(small.texture);
  const sum = weights.map((weight, i) => smoothly(copies, i).mul(weight / weights.reduce((a, b) => a + b))).reduce((a, b) => a.add(b));
  const passes = [fullScreen(highlights(source, pixel), small), fullScreen(vec4(sum, 1), pictureTarget('bloom'))];
  const targets: readonly RenderTarget[] = passes.map(({ target }) => target);
  return {
    texture: targets[1]!.texture,
    resize(width, height) {
      pixel.value.set(1 / width, 1 / height);
      // At least as large as the smallest copy needs.
      const part = (length: number) => Math.max(2 ** (LEVELS - 1), Math.round(length / SHRINK));
      for (const target of targets) target.setSize(part(width), part(height));
    },
    render(renderer) {
      for (const pass of passes) pass.render(renderer);
    },
    dispose() {
      for (const pass of passes) pass.dispose();
    },
  };
}
