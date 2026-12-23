// Smooths the raw depth of the fluid in screen space, after the narrow-range filter of Truong and Yuksel 2018, and
// smooths the outline with it.
//
// All of this happens at half the size of the raw picture. Channel R is the distance along the view, G the share of the neighbourhood that is fluid. The outline of the fluid is
// where G is one half. That fills the dents between particles and cuts their bumps, and gives an outline that stays
// sharp when the picture is enlarged. Outside of the raw shapes R continues the surface.

import { type Node, type Texture } from 'three/webgpu';
import { abs, exp, float, Fn, If, int, ivec2, Loop, max, min, mix, screenCoordinate, screenUV, select, smoothstep, texture, vec2, vec3, vec4 } from 'three/tsl';
import type { FluidLook } from './look';
import { bodyOf, within } from './shapes';

type Float = Node<'float'>;

/** Samples to either side. */
const SAMPLES = 8;
/** A pass reads as far as this many times the width of its blur. */
const REACH = 2.2;
/**
 * Share of the whole width that each of the two rounds has. The gap between the samples of the second one is a pixel
 * smaller, so the gaps have no common factor, and no pattern is left. The two together are nearly round.
 */
const ROUNDS = [0.8, 0.6] as const;
/** Two surfaces are different strands when they are this many radii apart. */
const RANGE = 6;
/** And at this distance in the scene they always are. */
const APART = 0.08;
/** Width of the blur over the radius of a particle: for a drop or a thin run, which a wide blur would remove, and for a broad body. */
const SPREAD = { narrow: 0.75, broad: 2.5 } as const;

export interface Maps {
  readonly coarse: Texture;
  readonly broad: Texture;
}

/** Mean distance, radius of the particles and thickness of the body around a place. W is 0 far from any fluid. */
export function surroundings(coarse: Texture, look: FluidLook) {
  const sum = texture(coarse, screenUV).level(look.level).toVar();
  const weight = max(sum.w, 1e-9);
  return { any: sum.w.greaterThan(1e-7), distance: sum.x.div(weight), radius: sum.y.div(weight), body: sum.z.div(weight) };
}

/** 1 where everything within one or two particles is fluid. Its mipmaps tell how near such a place is. */
export const broadness = (coarse: Texture, look: FluidLook): Node<'vec4'> => vec4(smoothstep(0.9, 1, texture(coarse, screenUV).level(look.level).w), 0, 0, 1);

/** Width of the blur in pixels of the passes that smooth. */
export function blurOf({ broad }: Maps, look: FluidLook, around: ReturnType<typeof surroundings>): Float {
  const near = smoothstep(0.02, 0.3, texture(broad, screenUV).level(look.level.add(1.5)).x);
  const world = around.radius.mul(mix(SPREAD.narrow, SPREAD.broad, near));
  return world.mul(look.small.y).div(look.tangent.y.mul(2).mul(max(around.distance, 0.05))).clamp(0.6, 60);
}

/**
 * The raw picture at half its size: four pixels make the mean of the nearest surface among them, and the share that is
 * fluid. Threads and specks are left out, and `surfaceOf` adds them again. Without fluid, R is the distance of the object.
 */
export function halved(raw: Texture, look: FluidLook): Node<'vec4'> {
  return Fn(() => {
    const at = ivec2(screenCoordinate.xy).mul(2).toVar();
    const last = ivec2(look.size).sub(1);
    const texels = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => texture(raw).load(within(at.add(ivec2(x!, y!)), last)).rg.toVar());
    const parts = texels.map((texel) => select(texel.y.greaterThan(0), bodyOf(texel.y), 0).toVar());
    const nearest = texels.map((texel, i) => select(parts[i]!.greaterThan(0), texel.x, 1e6)).reduce((a, b) => min(a, b)).toVar();
    const object = texels.map((texel) => select(texel.y.greaterThan(0), 1e6, texel.x)).reduce((a, b) => min(a, b)).toVar();
    const [sum, count] = [vec2(0).toVar(), float(0).toVar()];
    texels.forEach((texel, i) => {
      sum.addAssign(vec2(texel.x, 1).mul(parts[i]!).mul(select(texel.x.lessThan(nearest.add(look.spacing.mul(2))), 1, 0)));
      count.addAssign(select(texel.y.greaterThan(0), parts[i]!, 1));
    });
    return select(sum.y.greaterThan(0), vec4(sum.x.div(max(sum.y, 1e-6)), sum.y.div(max(count, 1e-6)), 0, 1), vec4(select(object.lessThan(1e5), object, 0), 0, 0, 1));
  })();
}

/**
 * One direction of one round.
 *
 * Where G is 0 the picture holds the distance of the object, or 0. A place that the object covers says nothing about the
 * outline of the fluid behind it, so it does not count, and neither does a place with distance 0.
 */
export function smoothing(source: Texture, maps: Maps, look: FluidLook, along: readonly [number, number], round: 0 | 1): Node<'vec4'> {
  return Fn(() => {
    const at = ivec2(screenCoordinate.xy).toVar();
    const last = ivec2(look.small).sub(1);
    const load = (offset: Node<'int'>) => texture(source).load(within(at.add(ivec2(...along).mul(ivec2(offset, offset))), last)).rg;
    const here = load(int(0)).toVar();
    const result = vec4(here, 0, 1).toVar();
    const around = surroundings(maps.coarse, look);
    If(around.any, () => {
      const wide = blurOf(maps, look, around).toVar();
      const sigma = max(wide.mul(ROUNDS[round]), 0.5).toVar();
      const stride = int(max(wide.mul(ROUNDS[0] * REACH / SAMPLES).add(0.5).floor().sub(round), 1)).toVar();
      const radius = around.radius.toVar();
      // A surface seen almost from the side changes its distance fast without being two strands.
      const slope = abs(load(int(1)).x.sub(load(int(-1)).x)).mul(0.5);
      const range = min(radius.mul(RANGE).add(slope.mul(wide)), max(radius.mul(RANGE), APART)).toVar();
      /** The surface that this pixel belongs to: its own, or outside of the shapes the closest one. */
      const layer = select(here.y.greaterThan(0), here.x, 0).toVar();
      const fluid = here.y.greaterThan(0).select(1, 0).toVar();
      /** Sums of distance times weight, and of the weights, for this surface, a nearer and a farther one. */
      const same = vec2(here.x, 1).mul(here.y).toVar();
      const near = vec2(0).toVar();
      const far = vec2(0).toVar();
      const own = here.y.toVar();
      const cover = here.y.toVar();
      const weight = fluid.toVar();
      const bell = (offset: Float) => exp(offset.mul(offset).div(sigma.mul(sigma).mul(-2)));
      // The weights end at zero. Otherwise another strand would leave a mark where it enters the reach of the blur.
      const tail = bell(float(stride.mul(SAMPLES + 1))).toVar();
      /** The vote on whose pixel this is looks less far, or a strand would grow over the one behind it. */
      const vote = (w: Float) => w.mul(w).mul(w).mul(w);
      Loop({ start: int(1), end: int(SAMPLES), type: 'int', condition: '<=' }, ({ i }) => {
        const offset = i.mul(stride).toVar();
        const a = load(offset).toVar();
        const b = load(offset.negate()).toVar();
        const w = bell(float(offset)).sub(tail).div(tail.oneMinus()).toVar();
        If(layer.equal(0), () => {
          layer.assign(select(a.y.greaterThan(b.y), a.x, select(b.y.greaterThan(0), b.x, 0)));
        });
        const counts = (s: Node<'vec2'>) => s.y.greaterThan(0).or(s.x.greaterThan(layer.sub(range))).select(w, 0);
        // Another strand looks like more of the same to this one, and like nothing to a place beside both. Otherwise the
        // corners where two strands cross would fill up.
        const covers = (s: Node<'vec2'>) => select(layer.greaterThan(0).and(abs(s.x.sub(layer)).greaterThan(range)), min(s.y, here.y), s.y);
        cover.addAssign(covers(a).add(covers(b)).mul(w));
        weight.addAssign(counts(a).add(counts(b)));
        // A nearer strand is left out together with the sample on the other side, so that it never bends this surface.
        const fits = (s: Node<'vec2'>) => select(s.y.greaterThan(0), smoothstep(range.negate(), range.mul(-0.6), s.x.sub(layer)), 1);
        const pair = w.mul(fits(a)).mul(fits(b)).toVar();
        for (const s of [a, b]) {
          const share = vote(w).mul(s.y).toVar();
          own.addAssign(abs(s.x.sub(layer)).lessThanEqual(range).select(share, 0));
          near.addAssign(vec2(s.x, 1).mul(s.x.lessThan(layer.sub(range)).select(share, 0)));
          far.addAssign(vec2(s.x, 1).mul(s.x.greaterThan(layer.add(range)).select(share, 0)));
          // What lies far behind counts as just behind, which rounds the edge.
          const behind = s.x.sub(layer).toVar();
          same.addAssign(vec2(layer.add(mix(behind, radius, smoothstep(range.mul(0.4), range, behind))), 1).mul(pair.mul(s.y)));
        }
      });
      // Where two strands cross, the one that fills more of the surroundings wins. That smooths the line between them
      // and keeps it sharp. A pixel outside of the shapes votes for nobody.
      const half = near.y.add(far.y).add(own).mul(0.5).toVar();
      const mean = (sum: Node<'vec2'>) => sum.x.div(max(sum.y, 1e-6));
      const distance = select(near.y.greaterThan(half), mean(near), select(far.y.greaterThan(half), mean(far), select(same.y.greaterThan(1e-5), mean(same), layer)));
      const covered = cover.div(max(weight, 1e-5)).toVar();
      result.xy.assign(select(covered.greaterThan(1e-4), vec2(distance, covered), vec2(here.x, 0)));
    });
    return result;
  })();
}

/** Where the threads and specks are looked for, in pixels. */
const THIN_TAPS: readonly (readonly [x: number, y: number, weight: number])[] = [
  [0, 0, 1], [1, 0, 0.6], [-1, 0, 0.6], [0, 1, 0.6], [0, -1, 0.6], [1, 1, 0.36], [-1, 1, 0.36], [1, -1, 0.36], [-1, -1, 0.36],
];

/** Normal in the space of the camera, outline and distance of the bodies, at the size of the smoothed picture. */
export function bodiesOf(source: Texture, maps: Maps, look: FluidLook): Node<'vec4'> {
  return Fn(() => {
    const at = ivec2(screenCoordinate.xy).toVar();
    const last = ivec2(look.small).sub(1);
    const result = vec4(0, 0, 0, 0).toVar();
    const around = surroundings(maps.coarse, look);
    If(around.any, () => {
      const blur = blurOf(maps, look, around).toVar();
      // The difference over a few pixels hides the last of the noise of the depth.
      const wide = int(blur.mul(0.25).clamp(1, 6)).toVar();
      const load = (x: number, y: number) => texture(source).load(within(at.add(ivec2(x, y).mul(ivec2(wide, wide))), last)).rg.toVar();
      const here = load(0, 0);
      const range = around.radius.mul(RANGE).toVar();
      If(here.y.greaterThan(0.01), () => {
        /** Slope of the distance, from whichever side belongs to the same surface. */
        const slope = (a: Node<'vec2'>, b: Node<'vec2'>) => {
          const [up, down] = [a.x.sub(here.x).toVar(), here.x.sub(b.x).toVar()];
          const [upFits, downFits] = [a.y.greaterThan(0.01).and(abs(up).lessThan(range)), b.y.greaterThan(0.01).and(abs(down).lessThan(range))];
          return select(upFits.and(downFits), up.add(down).mul(0.5), select(upFits, up, select(downFits, down, 0)));
        };
        const [right, left, below, above] = [load(1, 0), load(-1, 0), load(0, 1), load(0, -1)];
        const apart = here.x.mul(look.tangent.y).mul(2).mul(float(wide)).div(look.small.y);
        const lean = vec2(slope(right, left), slope(below, above).negate()).div(apart).toVar();
        // Seen in perspective, a wall that faces the camera changes its distance across the picture.
        const screen = screenCoordinate.xy.div(look.small).mul(2).sub(1).mul(vec2(1, -1)).mul(look.tangent);
        const facing = vec3(lean, dot2(lean, screen).add(1).max(0.05)).normalize().toVar();
        // The blur flattens the surface near the outline. The outline itself tells how it has to turn away there.
        const outward = vec2(left.y.sub(right.y), below.y.sub(above.y)).div(float(wide).mul(2)).mul(blur).mul(2.35).toVar();
        result.assign(vec4(turnedAway(facing, outward).xy, here.y, here.x.sub(look.middle)));
      });
    });
    return result;
  })();
}

/** The bodies at full size, together with the threads and specks: everything that the composite needs. */
export function surfaceOf(bodies: Texture, raw: Texture, coarse: Texture, look: FluidLook): Node<'vec4'> {
  return Fn(() => {
    const at = ivec2(screenCoordinate.xy).toVar();
    const last = ivec2(look.size).sub(1);
    const result = vec4(0, 0, 0, 0).toVar();
    const around = surroundings(coarse, look);
    If(around.any, () => {
      const place = screenCoordinate.xy.mul(0.5).sub(0.5);
      const corner = ivec2(place.floor()).toVar();
      const part = place.fract().toVar();
      const taps = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => ({
        value: texture(bodies).load(within(corner.add(ivec2(x!, y!)), ivec2(look.small).sub(1))).toVar(),
        weight: (x ? part.x : part.x.oneMinus()).mul(y ? part.y : part.y.oneMinus()).toVar(),
      }));
      const share = taps.reduce<Float>((sum, { value, weight }) => sum.add(value.z.mul(weight)), float(0)).toVar();
      // Where two strands cross, the one with more of the four texels gets the pixel, by their weights.
      const covered = taps.map(({ value, weight }) => value.z.greaterThan(0.01).select(weight, 0).toVar() as Float);
      const front = taps.map(({ value }) => value.z.greaterThan(0.01).select(value.w, 1e6)).reduce((a, b) => min(a, b)).toVar();
      const inFront = taps.map(({ value }) => value.w.lessThan(front.add(look.spacing.mul(2))));
      const all = covered.reduce((a, b) => a.add(b)).toVar();
      const nearer = covered.map((weight, i) => inFront[i]!.select(weight, 0)).reduce((a, b) => a.add(b)).toVar();
      const nearest = nearer.greaterThanEqual(all.mul(0.5)).select(1, 0).toVar();
      const mean = vec4(0).toVar();
      taps.forEach(({ value }, i) => mean.addAssign(vec4(value.xy, 1, value.w).mul(covered[i]!).mul(inFront[i]!.select(nearest, nearest.oneMinus()))));
      mean.divAssign(max(mean.z, 1e-6));
      const normal = vec3(mean.xy, max(mean.xy.dot(mean.xy).oneMinus(), 1e-4).sqrt()).toVar();
      const distance = mean.w.add(look.middle).toVar();

      // Threads and specks, which the blur has left out, with a soft edge of one pixel.
      const [sum, size] = [vec2(0).toVar(), float(0).toVar()];
      for (const [x, y, weight] of THIN_TAPS) {
        const texel = texture(raw).load(within(at.add(ivec2(x, y)), last)).rg.toVar();
        const thin = select(texel.y.greaterThan(0), bodyOf(texel.y).oneMinus(), 0).mul(weight).toVar();
        sum.addAssign(vec2(texel.x, 1).mul(thin));
        size.addAssign(texel.y.fract().mul(2).mul(look.spacing).mul(thin));
      }
      const total = THIN_TAPS.reduce((all, tap) => all + tap[2], 0);
      const thin = sum.y.div(total).toVar();
      If(thin.greaterThan(0.01), () => {
        const away = sum.x.div(sum.y).toVar();
        // One that touches a body has sunk into it.
        const free = max(smoothstep(0.6, 0.3, share), smoothstep(around.radius.mul(-1.5), around.radius.mul(-3), away.sub(distance)));
        const shown = select(share.lessThan(0.05), 1, smoothstep(0.25, 0.6, thin).mul(free)).toVar();
        // A ring as wide as the shape itself tells on which side of it this pixel lies.
        const ring = size.div(sum.y).mul(look.size.y).div(look.tangent.y.mul(2).mul(away)).mul(0.75).clamp(1.5, 12).toVar();
        const slant = vec2(0).toVar();
        for (let k = 0; k < 8; k++) {
          const [x, y] = [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)];
          const tag = texture(raw).load(within(at.add(ivec2(vec2(x, y).mul(ring).add(0.5).floor())), last)).y.toVar();
          slant.addAssign(vec2(-x, y).mul(select(tag.greaterThan(0), bodyOf(tag).oneMinus(), 0)));
        }
        normal.assign(mix(normal, turnedAway(vec3(0, 0, 1), slant.div(2.6)), shown).normalize());
        distance.assign(mix(distance, away, shown));
        share.assign(max(share, thin.mul(select(share.lessThan(0.05), 1, free))));
      });
      result.assign(select(share.greaterThan(0.01), vec4(normal.xy, share, distance.sub(look.middle)), vec4(0)));
    });
    return result;
  })();
}

/** Bends a normal towards the outline. */
function turnedAway(facing: Node<'vec3'>, outward: Node<'vec2'>): Node<'vec3'> {
  const steep = outward.length().toVar();
  const turned = outward.div(max(steep, 1e-4)).mul(min(steep, 0.97)).toVar();
  return facing.mul(turned.dot(turned).oneMinus().sqrt()).add(vec3(turned, 0)).normalize();
}

const dot2 = (a: Node<'vec2'>, b: Node<'vec2'>) => a.x.mul(b.x).add(a.y.mul(b.y));
