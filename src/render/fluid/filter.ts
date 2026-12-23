// Smooths the raw depth of the fluid in screen space, after the narrow-range filter of Truong and Yuksel 2018, and
// smooths the outline with it.
//
// Channel R is the distance along the view, G the share of the neighbourhood that is fluid. The outline of the fluid is
// where G is one half. That fills the dents between particles and cuts their bumps, and gives an outline that stays
// sharp when the picture is enlarged. Outside of the raw shapes R continues the surface.

import { type Node, type Texture } from 'three/webgpu';
import { abs, exp, float, Fn, If, int, ivec2, Loop, max, min, mix, screenCoordinate, screenUV, select, smoothstep, texture, vec2, vec4 } from 'three/tsl';
import type { FluidLook } from './look';
import { within } from './shapes';

type Float = Node<'float'>;

/** Samples to either side of the wide passes. */
const WIDE = 9;
const FINE = 5;
/** The wide pass reads as far as this many times the width of the blur. */
const REACH = 2.2;
/** Two surfaces are different strands when they are this many radii apart. */
const RANGE = 4;
/** And at this distance in the scene they always are. */
const APART = 0.08;
/**
 * Width of the blur over the thickness of the body, and its limits over the radius of a particle. A sheet has no outline
 * that a wide blur could thin, so even a single layer of particles gets `sheet` as its least width.
 */
const SPREAD = { body: 0.52, least: 0.7, sheet: 1.8, most: 2.2 } as const;
/** Share of the surroundings, about four particles wide, that is fluid, from a strand to a sheet. */
const FILLED = [0.8, 0.99] as const;

/** Mean distance, radius of the particles and thickness of the body around a place. W is 0 far from any fluid. */
export function surroundings(coarse: Texture, look: FluidLook) {
  const sum = texture(coarse, screenUV).level(look.level).toVar();
  const weight = max(sum.w, 1e-9);
  return { any: sum.w.greaterThan(1e-7), distance: sum.x.div(weight), radius: sum.y.div(weight), body: sum.z.div(weight), filled: texture(coarse, screenUV).level(look.level.add(2)).w };
}

/** Width of the blur in pixels of the fluid passes. */
export function blurOf(look: FluidLook, around: ReturnType<typeof surroundings>): Float {
  const world = around.body.mul(SPREAD.body).clamp(around.radius.mul(mix(SPREAD.least, SPREAD.sheet, smoothstep(...FILLED, around.filled))), around.radius.mul(SPREAD.most));
  return world.mul(look.size.y).div(look.tangent.y.mul(2).mul(max(around.distance, 0.05))).clamp(0.6, 40);
}

/**
 * One direction. The wide pass skips pixels, and the fine pass removes the pattern that this leaves.
 *
 * Where G is 0 the raw picture holds the distance of the object. A place that the object covers says nothing about the
 * outline of the fluid behind it, so it does not count.
 */
export function smoothing(source: Texture, coarse: Texture, look: FluidLook, along: readonly [number, number], fine: boolean, raw = false): Node<'vec4'> {
  return Fn(() => {
    const at = ivec2(screenCoordinate.xy).toVar();
    const last = ivec2(look.size).sub(1);
    const load = (offset: Node<'int'>) => {
      const texel = texture(source).load(within(at.add(ivec2(...along).mul(ivec2(offset, offset))), last)).rg;
      // The raw picture holds 1 plus the index of the fluid.
      return raw ? texel.min(vec2(1e6, 1)) : texel;
    };
    const here = load(int(0)).toVar();
    const result = vec4(here, 0, 1).toVar();
    const around = surroundings(coarse, look);
    If(around.any, () => {
      const wide = blurOf(look, around).toVar();
      const step = max(wide.mul(REACH).div(WIDE).add(0.5).floor(), 1).toVar();
      const sigma = (fine ? step.mul(0.8).clamp(0.9, 3) : wide).toVar();
      const stride = (fine ? int(1) : int(step)).toVar();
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
      const count = fine ? FINE : WIDE;
      const bell = (offset: Float) => exp(offset.mul(offset).div(sigma.mul(sigma).mul(-2)));
      // The weights end at zero. Otherwise another strand would leave a mark where it enters the reach of the blur.
      const tail = bell(float(stride.mul(count + 1))).toVar();
      /** The vote on whose pixel this is looks less far, or a strand would grow over the one behind it. */
      const vote = (w: Float) => (fine ? w.mul(w) : w.mul(w).mul(w).mul(w));
      Loop({ start: int(1), end: int(count), type: 'int', condition: '<=' }, ({ i }) => {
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
          same.addAssign(vec2(select(s.x.greaterThan(layer.add(range)), layer.add(radius), s.x), 1).mul(pair.mul(s.y)));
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
/** Normal in the space of the camera, outline and distance: everything that the composite needs, at the scale of the fluid. */
export function surfaceOf(source: Texture, coarse: Texture, look: FluidLook): Node<'vec4'> {
  return Fn(() => {
    const at = ivec2(screenCoordinate.xy).toVar();
    const last = ivec2(look.size).sub(1);
    const load = (x: number, y: number) => texture(source).load(within(at.add(ivec2(x, y)), last)).rg;
    const here = load(0, 0).toVar();
    const result = vec4(0, 0, 0, 0).toVar();
    If(here.y.greaterThan(0.01), () => {
      const around = surroundings(coarse, look);
      const range = around.radius.mul(3).toVar();
      /** Slope of the distance, from whichever side belongs to the same surface. */
      const slope = (a: Node<'vec2'>, b: Node<'vec2'>) => {
        const [up, down] = [a.x.sub(here.x).toVar(), here.x.sub(b.x).toVar()];
        const [upFits, downFits] = [a.y.greaterThan(0.01).and(abs(up).lessThan(range)), b.y.greaterThan(0.01).and(abs(down).lessThan(range))];
        return select(upFits.and(downFits), up.add(down).mul(0.5), select(upFits, up, select(downFits, down, 0)));
      };
      // One pixel to each side would show the noise of the depth, two do not.
      const wide = 2;
      const [right, left, below, above] = [load(wide, 0).toVar(), load(-wide, 0).toVar(), load(0, wide).toVar(), load(0, -wide).toVar()];
      const apart = here.x.mul(look.tangent.y).mul(2 * wide).div(look.size.y);
      const lean = vec2(slope(right, left), slope(below, above).negate()).div(apart).toVar();
      // Seen in perspective, a wall that faces the camera changes its distance across the picture.
      const screen = screenCoordinate.xy.div(look.size).mul(2).sub(1).mul(vec2(1, -1)).mul(look.tangent);
      const facing = vec4(lean, dot2(lean, screen).add(1).max(0.05), 0).xyz.normalize().toVar();
      // The blur flattens the surface near the outline. The outline itself tells how it has to turn away there.
      const outward = vec2(left.y.sub(right.y), below.y.sub(above.y)).div(2 * wide).mul(blurOf(look, around)).mul(2.35).toVar();
      const steep = outward.length().toVar();
      const turned = outward.div(max(steep, 1e-4)).mul(min(steep, 0.97)).toVar();
      const left2 = turned.dot(turned).oneMinus().sqrt();
      const normal = facing.mul(left2).add(vec4(turned, 0, 0).xyz).normalize();
      result.assign(vec4(normal.xy, here.y, here.x.sub(look.middle)));
    });
    return result;
  })();
}

const dot2 = (a: Node<'vec2'>, b: Node<'vec2'>) => a.x.mul(b.x).add(a.y.mul(b.y));
