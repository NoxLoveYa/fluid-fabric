// Depth of field as a lens makes it: every point of light becomes a disc, whose size grows with its distance to the
// plane in focus. The blur is gathered at half size, in two layers:
//
// - behind: what is farther than the plane in focus. Sharp things are left out, so that they get no halo.
// - near: what is closer. It spreads over the sharp picture, with an opacity of its own.
//
// DepthOfFieldNode of three.js blurs everything into both layers, which gives sharp things a halo.
//
// | Pass    | Size      | Content                                                          |
// |---------|-----------|------------------------------------------------------------------|
// | circle  | full      | radius of the disc in pixels, below zero in front of the focus   |
// | half    | half      | colour and radius, sharp and blurred places kept apart           |
// | tiles   | 1/16      | largest radius of anything near, twice: collected, then spread   |
// | gather  | half      | both layers                                                      |
// | fill    | half      | both layers without the gaps between the samples                 |
// | result  | full      | sharp picture and both layers put together                       |

import { RedFormat, Vector2, type Node, type Texture, type WebGPURenderer } from 'three/webgpu';
import {
  float, Fn, If, int, ivec2, Loop, max, min, mix, outputStruct, property, screenCoordinate, screenUV, select, smoothstep, texture, uniform, vec2, vec4, vogelDiskSample,
} from 'three/tsl';
import { within } from '../fluid/shapes';
import { fullScreen, pictureTarget } from './pass';

/** Radius of the opening of the lens in the scene, for the setting at 1. */
const OPENING = 0.11;
/** Largest radius of a disc, as a share of the height of the picture. */
export const LARGEST = 0.034;
const SAMPLES = 44;
/** The near layer comes in over these radii. The sharp picture has to go at the same pace, or the backdrop would show through. */
const NEAR = [1, 2.5] as const;
/** Half-size pixels on one side of a tile. */
const TILE = 8;

export interface DepthOfField {
  readonly texture: Texture;
  /** `strength` is the setting, `focus` the distance of the sharp plane and `tangent` half the height of the view at distance 1. */
  set(strength: number, focus: number, tangent: number): void;
  resize(width: number, height: number): void;
  render(renderer: WebGPURenderer): void;
  dispose(): void;
}

/** `distance` tells how far away the nearest surface at this pixel is. */
export function createDepthOfField(source: Texture, distance: (pixel: Node<'ivec2'>) => Node<'float'>): DepthOfField {
  const size = uniform(new Vector2(1, 1));
  const half = uniform(new Vector2(1, 1));
  const tiled = uniform(new Vector2(1, 1));
  const focus = uniform(3);
  /** Radius in pixels of something infinitely far away. */
  const widest = uniform(0);
  const limit = uniform(1);

  const targets = {
    circle: pictureTarget('focus circle', RedFormat), half: pictureTarget('focus half'),
    tiles: pictureTarget('focus tiles', RedFormat), spread: pictureTarget('focus spread', RedFormat),
    gather: pictureTarget('focus gather', undefined, 2), fill: pictureTarget('focus fill', undefined, 2),
    result: pictureTarget('focus result'),
  };
  const pixel = ivec2(screenCoordinate.xy);
  const load = (from: Texture, at: Node<'ivec2'>, of: Node<'vec2'>) => texture(from).load(within(at, ivec2(of).sub(1)));

  const circle = Fn(() => {
    const away = distance(pixel).toVar();
    return vec4(away.sub(focus).div(away).mul(widest).clamp(limit.negate(), limit), 0, 0, 1);
  })();

  // Of four pixels, near ones win over far ones, and blurred ones over sharp ones. Mixed, their radii would cancel out.
  const halved = Fn(() => {
    const taps = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => {
      const at = pixel.mul(2).add(ivec2(x!, y!));
      const radius = load(targets.circle.texture, at, size).r.toVar();
      // The outline of something near is blended with what is behind it. Its discs would spread that, so they take the colour
      // of the next pixel inwards.
      const inwards = vec2(0).toVar();
      for (const [dx, dy] of [[x! * 2 - 1, 0], [0, y! * 2 - 1]] as const) {
        for (const side of [1, -1]) {
          const beside = load(targets.circle.texture, at.add(ivec2(dx * side, dy * side)), size).r;
          inwards.subAssign(vec2(dx * side, dy * side).mul(select(beside.greaterThan(radius.add(NEAR[1])), 1, 0)));
        }
      }
      const from = at.add(ivec2(select(radius.lessThan(-0.75), inwards, vec2(0))));
      return vec4(load(source, from, size).rgb, radius).toVar();
    });
    const nearest = taps.map((tap) => tap.a as Node<'float'>).reduce((a, b) => min(a, b)).toVar();
    const near = nearest.lessThan(-0.75);
    const sum = vec4(0).toVar();
    const all = float(0).toVar();
    for (const tap of taps) {
      const bright = max(tap.r, max(tap.g, tap.b));
      const weight = select(near, tap.a.negate(), tap.a).clamp(0.002, 4).div(bright.mul(0.35).add(1)).toVar();
      sum.addAssign(tap.mul(weight));
      all.addAssign(weight);
    }
    return sum.div(all);
  })();

  const tiles = Fn(() => {
    const most = float(0).toVar();
    for (let y = 0; y < TILE; y += 2) for (let x = 0; x < TILE; x += 2) {
      const at = pixel.mul(TILE).add(ivec2(x + ((y / 2) % 2), y));
      most.assign(max(most, load(targets.half.texture, at, half).a.negate()));
    }
    return vec4(most, 0, 0, 1);
  })();
  const reach = 3;
  const spread = Fn(() => {
    const most = float(0).toVar();
    for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) {
      const there = load(targets.tiles.texture, pixel.add(ivec2(x, y)), tiled).r;
      // A tile counts where its discs can reach, one tile early, because the result gets blended between tiles.
      const gap = Math.max(0, Math.hypot(Math.max(0, Math.abs(x) - 1), Math.max(0, Math.abs(y) - 1))) * TILE * 2;
      most.assign(max(most, select(there.greaterThanEqual(gap), there, 0)));
    }
    return vec4(most, 0, 0, 1);
  })();

  /**
   * A shader can return one value, so the second one leaves it through a variable. Sums have to be made in it as well: three.js
   * takes a local variable that only this one reads for unused, and leaves its sums out.
   */
  const nearLayer = property('vec4', 'nearLayer');
  const layers = Fn(() => {
    const here = load(targets.half.texture, pixel, half).toVar();
    const nearby = texture(targets.spread.texture, screenUV).r;
    // Radii are in pixels of the whole picture.
    const radius = max(here.a.abs(), nearby).toVar();
    // Few samples lie inside of a small disc when something near widens the search, so the pixel itself counts as one.
    const behind = vec4(here.rgb, 1).mul(select(here.a.lessThan(-0.75), 0.02, 1)).toVar();
    nearLayer.assign(vec4(0));
    If(radius.greaterThan(0.75), () => {
      const own = max(here.a, 0).toVar();
      const inFront = here.a.lessThan(-0.75).toVar();
      const area = radius.mul(radius).div(SAMPLES).toVar();
      Loop(SAMPLES, ({ i }) => {
        const offset = vogelDiskSample(int(i), int(SAMPLES), float(0.4)).mul(radius).toVar();
        const at = screenUV.add(offset.div(size)).toVar();
        // Between something near and something sharp, a blended sample would be a small disc in the colour of the sharp one.
        const whole = at.mul(half).floor().add(0.5).div(half);
        const tap = texture(targets.half.texture, select(nearby.greaterThan(0.75), whole, at)).level(float(0)).toVar();
        const from = offset.length().toVar();
        // A disc covers this pixel when it is larger than the way to it. Behind a sharp thing nothing may take its colour.
        // Through something near, whatever is clearly farther shows, also when that is a little in front of the focus.
        const wide = select(inFront, max(tap.a.add(1), tap.a.sub(here.a).sub(1).mul(0.5)).clamp(0, 1), smoothstep(0.4, 1.6, tap.a).mul(min(tap.a, own).sub(from).mul(0.5).add(1).clamp(0, 1)));
        behind.addAssign(vec4(tap.rgb, 1).mul(wide));
        const close = tap.a.negate().toVar();
        // The light of a point spreads over its whole disc.
        const strength = close.sub(from).mul(0.5).add(1).clamp(0, 1).mul(smoothstep(...NEAR, close)).mul(area.div(max(close.mul(close), 1))).toVar();
        nearLayer.addAssign(vec4(tap.rgb, 1).mul(strength));
      });
    });
    nearLayer.assign(vec4(nearLayer.rgb.div(max(nearLayer.a, 1e-4)), nearLayer.a.clamp(0, 1)));
    return vec4(behind.rgb.div(behind.a), 1);
  })();

  const [behindGathered, nearGathered] = targets.gather.textures as [Texture, Texture];
  const filled = Fn(() => {
    const own = load(targets.half.texture, pixel, half).a.toVar();
    const nearby = texture(targets.spread.texture, screenUV).r;
    /** Half the way between two samples of the gathering. The near layer gets more, because few samples make up its thin edge. */
    const step = (radius: Node<'float'>, wide = 1.1) => radius.mul(wide / Math.sqrt(SAMPLES)).div(size);
    const [farStep, nearStep] = [step(own.abs()).toVar(), step(max(own.abs(), nearby), 1.5).toVar()];
    const behind = vec4(0).toVar();
    nearLayer.assign(vec4(0));
    for (const [x, y] of [[0, 0], [1, 0], [0.707, 0.707], [0, 1], [-0.707, 0.707], [-1, 0], [-0.707, -0.707], [0, -1], [0.707, -0.707]] as const) {
      behind.addAssign(texture(behindGathered, screenUV.add(farStep.mul(vec2(x, y)))).level(float(0)));
      const tap = texture(nearGathered, screenUV.add(nearStep.mul(vec2(x, y)))).level(float(0)).toVar();
      nearLayer.addAssign(vec4(tap.rgb.mul(tap.a), tap.a));
    }
    nearLayer.divAssign(9);
    return behind.div(9);
  })();

  const [behindFilled, nearFilled] = targets.fill.textures as [Texture, Texture];
  const result = Fn(() => {
    const own = load(targets.circle.texture, pixel, size).r.toVar();
    const beside = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).map(([x, y]) => ({ x, y, radius: load(targets.circle.texture, pixel.add(ivec2(x, y)), size).r.toVar() }));
    // The outline of a sharp thing is blended with what is behind it, so its last pixel stays sharp as a whole.
    const least = beside.reduce<Node<'float'>>((all, { radius }) => min(all, radius.abs()), own.abs());
    // The outline of a blurred thing is blended with the sharp one behind it, and would stay as a line. The next pixel of
    // the sharp one has a colour of its own.
    const near = (radius: Node<'float'>) => radius.lessThan(own.min(0).sub(NEAR[1])).select(1, 0);
    const [away, around] = [vec2(0).toVar(), float(0).toVar()];
    for (const { x, y, radius } of beside) {
      away.subAssign(vec2(x, y).mul(near(radius)));
      around.addAssign(near(radius));
    }
    const sharp = load(source, pixel.add(ivec2(away.mul(2))), size).rgb;
    const behind = texture(behindFilled, screenUV).level(float(0)).rgb;
    const layer = texture(nearFilled, screenUV).level(float(0)).toVar();
    // What is in front of the focus has nothing sharp in front of it, and a pixel among such ones belongs to them.
    const blurred = select(around.greaterThan(2.5), 1, select(own.lessThan(0), smoothstep(...NEAR, own.negate()), smoothstep(0.6, 1.8, least)));
    // Discs cover half of the light at an outline. Nobody knows what lies behind it, so whatever is sharp there would end at
    // the outline as if it were cut. Closed up to its outline, the near layer fades over the sharp picture alone.
    const opacity = smoothstep(0, 0.5, layer.a);
    return vec4(mix(mix(sharp, behind, blurred), layer.rgb.div(max(layer.a, 1e-4)), opacity), 1);
  })();

  const passes = [
    fullScreen(circle, targets.circle), fullScreen(halved, targets.half), fullScreen(tiles, targets.tiles), fullScreen(spread, targets.spread),
    fullScreen(outputStruct(layers, nearLayer), targets.gather), fullScreen(outputStruct(filled, nearLayer), targets.fill), fullScreen(result, targets.result),
  ];
  return {
    texture: targets.result.texture,
    set(strength, at, tangent) {
      focus.value = at;
      widest.value = (OPENING * strength * size.value.y) / (2 * tangent * at);
    },
    resize(width, height) {
      const part = (by: number): [number, number] => [Math.ceil(width / by), Math.ceil(height / by)];
      size.value.set(width, height);
      half.value.set(...part(2));
      tiled.value.set(...part(2 * TILE));
      limit.value = Math.min(LARGEST * height, (reach - 1) * TILE * 2 + TILE);
      for (const target of [targets.circle, targets.result]) target.setSize(width, height);
      for (const target of [targets.half, targets.gather, targets.fill]) target.setSize(...part(2));
      for (const target of [targets.tiles, targets.spread]) target.setSize(...part(2 * TILE));
    },
    render(renderer) {
      for (const pass of passes) pass.render(renderer);
    },
    dispose() {
      for (const pass of passes) pass.dispose();
    },
  };
}
