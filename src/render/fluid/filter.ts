// Smooths the raw depth of the fluid in screen space, after the narrow-range filter of Truong and Yuksel 2018, and
// smooths the outline with it.
//
// All of this happens at half the size of the raw picture. Channel R is the distance along the view, G the share of the
// neighbourhood that is fluid. The outline of the fluid is where G is one half. That fills the dents between particles
// and cuts their bumps, and gives an outline that stays sharp when the picture is enlarged. Outside of the raw shapes R
// continues the surface.

import { type Node, type Texture } from 'three/webgpu';
import { abs, exp, float, Fn, If, int, ivec2, Loop, max, min, mix, screenCoordinate, screenUV, select, smoothstep, texture, vec2, vec3, vec4 } from 'three/tsl';
import type { FluidLook } from './look';
import { blurredOf, exactOf, within } from './shapes';

type Float = Node<'float'>;

/** Samples to either side. */
const SAMPLES = 8;
/** A pass reads as far as this many times the width of its blur. */
const REACH = 2.2;
/**
 * Share of the whole width that each round has. The gap between the samples goes with it, so each round removes the pattern
 * that the gaps of the one before leave where two surfaces meet, and the last hardly has gaps. Together the squares are 1.
 */
const ROUNDS = [0.88, 0.42, 0.22] as const;
/** Two surfaces are different strands when they are this many radii apart, and at least this distance in the scene. */
const RANGE = 3;
const APART = 0.06;
/**
 * How much a strand behind counts as more of the one in front. Below 1 the one in front stays round at its edge. Its
 * share stays above `FLOOR`, or a small drop in front of a pool would open a hole in both.
 */
const BEHIND = 0.6;
const FLOOR = 0.65;
/** Width of the blur over the radius of a particle: for a drop or a thin run, which a wide blur would remove, and for a broad body. */
const SPREAD = { narrow: 1.2, broad: 2.5 } as const;
/** The widest blur in the scene, so that the large particles of the lower tiers do not cost a body its corners. */
const WIDEST = 0.036;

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

/**
 * 1 in the middle of a body about five radii wide or wider, which the wide blur cannot remove. Its mipmaps tell how near
 * that is. Two thin strands that cross in the picture fill it as well, but their distances differ.
 */
export const broadness = (coarse: Texture, look: FluidLook): Node<'vec4'> => Fn(() => {
  const full = smoothstep(0.8, 0.97, texture(coarse, screenUV).level(look.level.add(1.1)).w).toVar();
  If(full.greaterThan(0), () => {
    const middle = surroundings(coarse, look).distance.toVar();
    const reach = look.level.exp2().mul(1.2 * 4).div(look.size).toVar();
    const spread = vec2(0).toVar();
    for (let k = 0; k < 8; k++) {
      const tap = texture(coarse, screenUV.add(reach.mul(vec2(Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4))))).level(look.level.sub(1).max(0)).toVar();
      const off = tap.x.div(max(tap.w, 1e-6)).sub(middle);
      spread.addAssign(vec2(off.mul(off), 1).mul(tap.w));
    }
    full.mulAssign(smoothstep(APART * APART * 0.3, APART * APART * 0.12, spread.x.div(max(spread.y, 1e-6))));
  });
  return vec4(full, 0, 0, 1);
})();

/** Width of the blur in pixels of the passes that smooth. */
export function blurOf({ broad }: Maps, look: FluidLook, around: ReturnType<typeof surroundings>): Float {
  const near = smoothstep(0.02, 0.3, texture(broad, screenUV).level(look.level.add(1.5)).x);
  const world = min(around.radius.mul(mix(SPREAD.narrow, SPREAD.broad, near)), float(WIDEST));
  return world.mul(look.small.y).div(look.tangent.y.mul(2).mul(max(around.distance, 0.05))).clamp(0.6, 60);
}

/**
 * The raw picture at half its size: four pixels make the mean of the nearest surface among them, and the share that is
 * fluid. Specks are left out, and `surfaceOf` adds them again. Without fluid, R is the distance of the object.
 */
export function halved(raw: Texture, look: FluidLook): Node<'vec4'> {
  return Fn(() => {
    const at = ivec2(screenCoordinate.xy).mul(2).toVar();
    const last = ivec2(look.size).sub(1);
    const texels = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => texture(raw).load(within(at.add(ivec2(x!, y!)), last)).rg.toVar());
    const parts = texels.map((texel) => select(texel.y.greaterThan(0), blurredOf(texel.y), 0).toVar());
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
export function smoothing(source: Texture, maps: Maps, look: FluidLook, along: readonly [number, number], round: 0 | 1 | 2): Node<'vec4'> {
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
      const stride = int(max(wide.mul(ROUNDS[round] * REACH / SAMPLES).add(0.5).floor(), 1)).toVar();
      const radius = around.radius.toVar();
      const range = max(radius.mul(RANGE), APART).toVar();
      /** The surface that this pixel belongs to: its own, or outside of the shapes the closest one. */
      const layer = select(here.y.greaterThan(0), here.x, 0).toVar();
      const fluid = here.y.greaterThan(0).select(1, 0).toVar();
      /** Sums of distance times weight, and of the weights, for this surface, a nearer and a farther one. */
      const same = vec2(here.x, 1).mul(here.y).toVar();
      const near = vec2(0).toVar();
      const far = vec2(0).toVar();
      const own = here.y.toVar();
      const cover = here.y.toVar();
      // More than one round would otherwise add up to a web between the strands.
      const inside = smoothstep(0.3, 0.6, here.y).toVar();
      /** The same sum, with the strands behind counted in full. */
      const backed = here.y.toVar();
      const weight = fluid.toVar();
      const bell = (offset: Float) => exp(offset.mul(offset).div(sigma.mul(sigma).mul(-2)));
      // The weights end at zero. Otherwise another strand would leave a mark where it enters the reach of the blur.
      const tail = bell(float(stride.mul(SAMPLES + 1))).toVar();
      /** The vote on whose pixel this is looks less far, or a strand would grow over the one behind it. */
      const vote = (w: Float) => w.mul(w).mul(w).mul(w);
      /** How surely a sample this far off is another strand. A ledge about as high as the range belongs to both. */
      const other = (off: Float) => round === 0 ? float(0) : smoothstep(range, range.mul(1.7), off);
      Loop({ start: int(1), end: int(SAMPLES), type: 'int', condition: '<=' }, ({ i }) => {
        const offset = i.mul(stride).toVar();
        const a = load(offset).toVar();
        const b = load(offset.negate()).toVar();
        const w = bell(float(offset)).sub(tail).div(tail.oneMinus()).toVar();
        If(layer.equal(0), () => {
          layer.assign(select(a.y.greaterThan(b.y), a.x, select(b.y.greaterThan(0), b.x, 0)));
        });
        // Seen almost from the side, one surface spans more than the range. Then this place lies midway between both samples.
        const slope = select(min(a.y, b.y).greaterThan(0), smoothstep(range.mul(0.8), range.mul(0.3), abs(a.x.add(b.x).sub(layer.mul(2)))), 0).toVar();
        /** How far each sample lies behind this surface, apart from its slope. */
        const offOf = (s: Node<'vec2'>) => s.x.sub(layer).mul(slope.oneMinus()).toVar();
        const [offA, offB] = [offOf(a), offOf(b)];
        const both = [[a, offA], [b, offB]] as const;
        const counts = (s: Node<'vec2'>) => s.y.greaterThan(0).or(s.x.greaterThan(layer.sub(range))).select(w, 0);
        // Another strand looks like more of the same to this one, and like nothing to a place beside both. Otherwise the
        // corners where two strands cross would fill up.
        for (const [s, off] of both) {
          const other = layer.greaterThan(0).and(abs(off).greaterThan(range));
          const more = select(other, min(s.y, here.y).mul(inside), s.y).mul(w).toVar();
          backed.addAssign(more);
          cover.addAssign(more.mul(select(other.and(off.greaterThan(0)), BEHIND, 1)));
        }
        weight.addAssign(counts(a).add(counts(b)));
        // A nearer strand is left out together with the sample on the other side, so that it never bends this surface.
        const fits = (s: Node<'vec2'>, off: Float) => select(s.y.greaterThan(0), smoothstep(range.negate(), range.mul(-0.6), off), 1);
        const pair = w.mul(fits(a, offA)).mul(fits(b, offB)).toVar();
        for (const [s, off] of both) {
          const share = vote(w).mul(s.y).toVar();
          const [ahead, beyond] = [other(off.negate()).toVar(), other(off).toVar()];
          own.addAssign(share.mul(ahead.add(beyond).oneMinus()));
          near.addAssign(vec2(s.x, 1).mul(share.mul(ahead)));
          far.addAssign(vec2(s.x, 1).mul(share.mul(beyond)));
          // What lies far behind counts as just behind, which rounds the edge.
          const behind = mix(off, radius, smoothstep(range.mul(0.4), range, off));
          same.addAssign(vec2(layer.add(behind).add(s.x.sub(layer).mul(slope)), 1).mul(pair.mul(s.y)));
        }
      });
      // Where two strands cross, the one that fills more of the surroundings wins. That smooths the line between them
      // and keeps it sharp. A pixel outside of the shapes votes for nobody.
      const half = near.y.add(far.y).add(own).mul(0.5).toVar();
      const mean = (sum: Node<'vec2'>) => sum.x.div(max(sum.y, 1e-6));
      const distance = select(near.y.greaterThan(half), mean(near), select(far.y.greaterThan(half), mean(far), select(same.y.greaterThan(1e-5), mean(same), layer)));
      const covered = max(cover, min(backed, weight.mul(FLOOR))).div(max(weight, 1e-5)).toVar();
      result.xy.assign(select(covered.greaterThan(1e-4), vec2(distance, covered), vec2(here.x, 0)));
    });
    return result;
  })();
}

/** Where the threads and specks are looked for, in pixels. */
const THIN_TAPS: readonly (readonly [x: number, y: number, weight: number])[] = [
  [0, 0, 1], [1, 0, 0.6], [-1, 0, 0.6], [0, 1, 0.6], [0, -1, 0.6], [1, 1, 0.36], [-1, 1, 0.36], [1, -1, 0.36], [-1, -1, 0.36],
];

/** Normal of a surface from the distances around it, `step` pixels away. What is not within `range` is another surface. */
function facingOf(here: Node<'vec2'>, around: readonly Node<'vec2'>[], range: Float, step: Float, size: Node<'vec2'>, look: FluidLook): Node<'vec3'> {
  /** Slope of the distance, from whichever side belongs to the same surface. */
  const slope = (a: Node<'vec2'>, b: Node<'vec2'>) => {
    const [up, down] = [a.x.sub(here.x).toVar(), here.x.sub(b.x).toVar()];
    const [upFits, downFits] = [a.y.greaterThan(0.01).and(abs(up).lessThan(range)), b.y.greaterThan(0.01).and(abs(down).lessThan(range))];
    // Seen almost from the side, the same surface goes on in both, however far apart they are.
    const steep = min(a.y, b.y).greaterThan(0.01).and(abs(up.sub(down)).lessThan(range.mul(0.5)));
    return select(steep.or(upFits.and(downFits)), up.add(down).mul(0.5), select(upFits, up, select(downFits, down, 0)));
  };
  const [right, left, below, above] = around as readonly [Node<'vec2'>, Node<'vec2'>, Node<'vec2'>, Node<'vec2'>];
  const apart = here.x.mul(look.tangent.y).mul(2).mul(step).div(size.y);
  const lean = vec2(slope(right, left), slope(below, above).negate()).div(apart).toVar();
  // Seen in perspective, a wall that faces the camera changes its distance across the picture.
  const screen = screenCoordinate.xy.div(size).mul(2).sub(1).mul(vec2(1, -1)).mul(look.tangent);
  return vec3(lean, dot2(lean, screen).add(1).max(0.05)).normalize().toVar();
}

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
        const [right, left, below, above] = [load(1, 0), load(-1, 0), load(0, 1), load(0, -1)];
        const facing = facingOf(here, [right, left, below, above], range, float(wide), look.small, look);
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
      // Four texels alone would draw the line between two strands along their rows, in steps. Sixteen make it a curve. Where
      // all four agree, the others never outvote them, so this is only needed at the line.
      If(nearer.greaterThan(0).and(nearer.lessThan(all.sub(1e-4))), () => {
        const spline = (t: Float) => [t.oneMinus().pow(3), t.pow(3).mul(3).sub(t.mul(t).mul(6)).add(4), t.oneMinus().pow(3).mul(3).sub(t.oneMinus().pow(2).mul(6)).add(4), t.pow(3)].map((w) => w.div(6).toVar());
        const [across, down] = [spline(part.x), spline(part.y)];
        const [ahead, behind] = [vec4(0).toVar(), vec4(0).toVar()];
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
          const value = texture(bodies).load(within(corner.add(ivec2(x - 1, y - 1)), ivec2(look.small).sub(1))).toVar();
          const weight = value.z.greaterThan(0.01).select(across[x]!.mul(down[y]!), 0);
          const sample = vec4(value.xy, 1, value.w).mul(weight).toVar();
          const isAhead = value.w.lessThan(front.add(look.spacing.mul(2)));
          ahead.addAssign(isAhead.select(sample, vec4(0)));
          behind.addAssign(isAhead.select(vec4(0), sample));
        }
        const won = smoothstep(0.36, 0.64, ahead.z.div(max(ahead.z.add(behind.z), 1e-6)));
        mean.assign(mix(behind.div(max(behind.z, 1e-6)), ahead.div(max(ahead.z, 1e-6)), won));
      });
      const normal = vec3(mean.xy, max(mean.xy.dot(mean.xy).oneMinus(), 1e-4).sqrt()).toVar();
      const distance = mean.w.add(look.middle).toVar();

      // Threads and specks in their exact form, with a soft edge of one pixel. So is a drop in front of a body, which the
      // blur has taken for a part of it.
      // In the middle of a body the blur stays close to the raw surface, so there a drop shows sooner.
      const range = max(around.radius.mul(RANGE), APART).toVar();
      const ahead = mix(range.mul(0.85), look.spacing.mul(2.2), smoothstep(0.75, 0.95, share)).toVar();
      // The wide blur of a body also takes the drops in front of its outline. One has nothing of its own strand around it.
      // The ring lies around the middle of the drop, which the slope tells, so that all pixels of one drop agree.
      const alone = float(0).toVar();
      const texels = THIN_TAPS.map(([x, y]) => texture(raw).load(within(at.add(ivec2(x, y)), last)).rg.toVar());
      const own = texels[0]!.toVar();
      for (const texel of texels.slice(1)) own.assign(select(own.y.greaterThan(0), own, texel));
      const slant = vec2(0).toVar();
      THIN_TAPS.forEach(([x, y, weight], i) => slant.addAssign(vec2(-x, y).mul(texels[i]!.y.greaterThan(0).select(weight, 0))));
      // Their raw shape is exact, so its slope is too. Just outside of it the soft edge turns away.
      const round = vec3(0, 0, 1).toVar();
      If(own.y.greaterThan(0), () => {
        round.assign(select(texels[0]!.y.greaterThan(0), facingOf(texels[0]!, texels.slice(1, 5), look.spacing, float(1), look.size, look), vec3(slant.div(max(slant.length(), 1e-4)), 0)));
        const size = around.radius.mul(look.size.y).div(look.tangent.y.mul(2).mul(own.x)).toVar();
        const middle = screenCoordinate.xy.sub(round.xy.mul(vec2(1, -1)).mul(size)).toVar();
        const alike = float(0).toVar();
        for (let k = 0; k < 10; k++) {
          const there = texture(raw).load(within(ivec2(middle.add(size.mul(3).mul(vec2(Math.cos((k * Math.PI) / 5), Math.sin((k * Math.PI) / 5))))), last)).rg.toVar();
          alike.addAssign(there.y.greaterThan(0).and(there.x.sub(own.x).lessThan(range.mul(0.6))).select(1, 0));
        }
        alone.assign(alike.equal(0).select(1, 0));
      });
      const [sum, edge] = [vec2(0).toVar(), vec2(0).toVar()];
      THIN_TAPS.forEach(([x, y, weight], i) => {
        const texel = texels[i]!;
        const lost = share.greaterThan(0.3).or(alone.greaterThan(0)).select(smoothstep(ahead, ahead.mul(1.2), distance.sub(texel.x)).max(alone), 0);
        const thin = select(texel.y.greaterThan(0), max(exactOf(texel.y), lost), 0).mul(weight).toVar();
        sum.addAssign(vec2(texel.x, 1).mul(thin));
        edge.addAssign(vec2(-x, y).mul(thin));
      });
      const total = THIN_TAPS.reduce((all, tap) => all + tap[2], 0);
      // A line one pixel wide still has to pass one half.
      const thin = sum.y.div(total * 0.75).min(1).toVar();
      If(thin.greaterThan(0.01), () => {
        const away = sum.x.div(sum.y).toVar();
        // One that touches a body has sunk into it.
        const free = max(max(smoothstep(0.75, 0.55, share), alone), smoothstep(around.radius.mul(1.5), around.radius.mul(2.4), distance.sub(away)));
        const shown = select(share.lessThan(0.05), 1, smoothstep(0.25, 0.6, thin).mul(free)).toVar();
        const turned = select(texels[0]!.y.greaterThan(0), round, turnedAway(vec3(0, 0, 1), edge.div(sum.y).mul(2)));
        normal.assign(mix(normal, turned, shown).normalize());
        distance.assign(mix(distance, away, shown));
        share.assign(max(share, thin.mul(select(share.lessThan(0.05), 1, free))));
      });
      result.assign(select(share.greaterThan(0.01), vec4(normal.xy, share, distance.sub(look.middle)), vec4(0)));
    });
    return result;
  })();
}

/**
 * Bends a normal towards the outline, as far as it does not lean there already. Adding the two would make a flat band with
 * a hard inner edge along the outline.
 */
function turnedAway(facing: Node<'vec3'>, outward: Node<'vec2'>): Node<'vec3'> {
  const steep = outward.length().toVar();
  const way = outward.div(max(steep, 1e-4)).toVar();
  const lean = max(dot2(facing.xy, way), 0).toVar();
  const both = steep.mul(steep).mul(steep).add(lean.mul(lean).mul(lean)).add(1e-9).pow(1 / 3);
  const flat = facing.xy.add(way.mul(both.sub(lean))).toVar();
  const size = flat.length().toVar();
  const kept = flat.mul(min(size, 0.97).div(max(size, 1e-4))).toVar();
  return vec3(kept, kept.dot(kept).oneMinus().sqrt());
}

const dot2 = (a: Node<'vec2'>, b: Node<'vec2'>) => a.x.mul(b.x).add(a.y.mul(b.y));
