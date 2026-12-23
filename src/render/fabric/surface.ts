// What one point of the fabric looks like: which share of the pixel is thread, how the thread is turned, what soaked in.
//
// Lengths "in tiles" are repeats of the weave. Lengths "in R" are in the unit of tile channel R.

import type { Node } from 'three/webgpu';
import {
  abs, asin, attribute, cameraPosition, cos, cross, dFdx, dFdy, dot, exp, float, fract, length, max, min, mix,
  normalize, positionWorld, select, sin, smoothstep, sqrt, texture, varying, vec2, vec3,
} from 'three/tsl';
import type { FabricType } from '../../contracts/settings';
import type { FabricOutputs } from '../../contracts/simulation';
import { opacityOf } from '../fluid/look';
import type { Decal } from '../scene/decal';
import { NOISE_CELLS, TEXTILES, type FabricLook } from './look';
import { openingClearance, threadCoverage, threadDirection, threadHalfWidth } from './weave';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** Sheerness 1 leaves this much of a thread. */
const SHEEREST = 0.4;
/** The knot of a fishnet is this many times as wide as its cord. */
const KNOT = 1.8;
/** Area that the knots of one repeat add to their cords, in squares of half the width of a cord. */
const KNOT_AREA = 0.28;
/** A dried stain has its dark rim within this distance of its edge. */
const RIM = 0.011;
/** A stain with clean cloth this far around it is a speck: a plain round dot. */
const SPECK = 0.026;
/** Share of living cells around the place where cloth ends. A sheet ends inside of them, because scraps have steps. */
export const CUT = { sheet: 0.76, threads: 0.5 } as const;
/** A dead cell that is pulled to more than this, or pressed below it, is a scrap and no fringe. */
const SCRAP = { stretched: 1.35, pressed: 0.5, drawn: 1.8, crushed: 0.45 } as const;

export interface FabricMaps {
  readonly fabric: FabricOutputs;
  readonly decal: Decal | null;
}

/** Place on the grid, the frame of the cloth in the scene, and how the cloth is stretched there. */
export function clothFrame(look: FabricLook) {
  const uv = attribute('gridUv', 'vec2');
  const strain = attribute('strain', 'vec4');
  const across = attribute('normal', 'vec4');
  const along = attribute('tangent', 'vec4');
  /** Always away from the object. */
  const outward = normalize(varying(across.xyz)).toVar();
  const u = varying(along.xyz);
  const tangentU = normalize(u.sub(outward.mul(dot(u, outward)))).toVar();
  const tangentV = cross(outward, tangentU).toVar();
  return {
    uv, outward, tangentU, tangentV,
    at: uv.mul(look.cells).toVar(),
    strainU: max(strain.x, 0.2).toVar(), strainV: max(strain.y, 0.2).toVar(), shear: strain.z.toVar(),
    damage: across.w.toVar(),
    // At a tear the cells are pressed together, and there the threads would grow into closed plates.
    widest: mix(1, look.thickness.mul(1.5).min(1), smoothstep(0.02, 0.3, along.w)).toVar(),
  };
}

/** The threads alone, without tears, for one point of the weave. `blur` is added to half the width of the pixel, in tiles. */
export function weaveAt(look: FabricLook, type: FabricType, at: Vec2, pixelX: Vec2, pixelY: Vec2, widest: Float, blur: Float) {
  // The coverage below does the smoothing. An average of distances would only make thin threads vanish.
  const cell = look.tile.sample(at).grad(pixelX.mul(0.2), pixelY.mul(0.2)).toVar();
  const frame = look.frame.sample(at).grad(pixelX.mul(0.4), pixelY.mul(0.4)).mul(2).sub(1).toVar();
  const along = threadDirection(frame.zw).toVar();
  const outside = vec2(along.y.negate(), along.x);
  const half = length(vec2(dot(pixelX, outside), dot(pixelY, outside))).mul(0.5).add(blur).mul(look.steepness).max(1e-4).toVar();
  /** 1 where the threads are too fine to see one by one. */
  const spread = max(length(pixelX), length(pixelY)).mul(0.5).add(blur).mul(look.steepness).toVar();
  const far = smoothstep(0.16, 0.5, spread).toVar();
  /** The same for their relief. The loops of a knit are much larger than its yarn and show for longer. */
  const flat = type === 'knit' ? smoothstep(0.4, 1.1, spread).toVar() : far;
  // The ground net of lace is finer than the cords of its motifs.
  const halfWidth = (type === 'lace' ? widest.mul(smoothstep(0.35, 0.7, cell.g).mul(0.4).add(0.6)) : widest).toVar();
  const mean = look.coverage.sample(vec2(halfWidth.mul(63).add(0.5).div(64), 0.5)).r;

  let cover = threadCoverage(cell.r, halfWidth, half);
  // A motif is closed, however wide the pixel is.
  if (type === 'lace') cover = max(cover, smoothstep(0.35, 0.65, cell.a));
  let knot: { readonly share: Float; readonly toward: Vec2; readonly distance: Float } | null = null;
  let all = mean;
  if (type === 'fishnet') {
    // The cords run along both diagonals, so they cross where both of these are zero.
    const a = fract(at.x.add(at.y).add(0.5)).sub(0.5);
    const b = fract(at.x.sub(at.y).add(0.5)).sub(0.5);
    const from = vec2(a.add(b), a.sub(b)).mul(0.5).toVar();
    const distance = length(from).mul(2).toVar();
    const size = halfWidth.mul(KNOT);
    const share = smoothstep(half, half.negate(), distance.sub(size));
    // Alone, the knots would turn into a pattern of dots.
    cover = max(cover, share.mul(smoothstep(0.24, 0.1, half)));
    knot = { share: smoothstep(1.05, 0.7, distance.div(size)), toward: from.div(max(length(from), 1e-4)), distance: distance.div(size) };
    all = mean.add(halfWidth.mul(halfWidth).mul(KNOT_AREA)).min(1);
  }
  return { cell, frame, along, outside, halfWidth, far, flat, knot, cover: mix(cover, all, far).toVar() };
}

/** How far the triangle under this pixel is pulled, the most and the least of both directions, from its own corners alone. */
function pulledApart(uv: Vec2, size: Vec2): Vec2 {
  const [placeX, placeY] = [dFdx(positionWorld).toVar(), dFdy(positionWorld).toVar()];
  const [gridX, gridY] = [dFdx(uv).mul(size).toVar(), dFdy(uv).mul(size).toVar()];
  const area = gridX.x.mul(gridY.y).sub(gridX.y.mul(gridY.x)).toVar();
  const by = select(abs(area).lessThan(1e-14), 1e14, area.reciprocal()).toVar();
  const u = length(placeX.mul(gridY.y).sub(placeY.mul(gridX.y)).mul(by)).toVar();
  const v = length(placeY.mul(gridX.x).sub(placeX.mul(gridY.x)).mul(by)).toVar();
  return vec2(max(u, v), min(u, v));
}
export function fabricSurface(look: FabricLook, type: FabricType, maps: FabricMaps, front: boolean) {
  const textile = TEXTILES[type];
  const { fabric } = maps;
  const cloth = clothFrame(look);
  const { uv, at, strainU, strainV, shear, outward, tangentU, tangentV } = cloth;
  const pixelX = dFdx(at).toVar();
  const pixelY = dFdy(at).toVar();
  const facing = outward.mul(front ? 1 : -1).toVar();
  const view = normalize(cameraPosition.sub(positionWorld)).toVar();
  const slant = max(abs(dot(outward, view)), 0.08).toVar();
  const area = max(strainU.mul(strainV).mul(cos(shear)), 0.05).toVar();
  const inScene = (direction: Vec2) => tangentU.mul(direction.x.mul(strainU).add(direction.y.mul(strainV).mul(sin(shear))))
    .add(tangentV.mul(direction.y.mul(strainV).mul(cos(shear))));

  // ---- threads

  const rough = look.frame.sample(at).grad(pixelX.mul(0.4), pixelY.mul(0.4)).zw.mul(2).sub(1);
  const threadLine = inScene(threadDirection(rough)).toVar();
  const pulled = length(threadLine).toVar();
  const axis = threadLine.div(pulled).toVar();
  // The contract lets threads thin out by the mean stretch. A thread that is pulled along its own length gets thinner
  // by that length, and the cloth beside it opens by the rest of the area.
  const contractWidth = threadHalfWidth(look.thickness, strainU, strainV).toVar();
  const own = look.thickness.mul(textile.fullness).div(sqrt(pulled).mul(area.div(pulled))).clamp(contractWidth.mul(0.3), contractWidth.mul(1.3 * textile.fullness));
  // Round threads do not get narrower when the cloth is seen from the side, but the gaps between them do.
  const lean = dot(view, axis).toVar();
  const leaning = sqrt(max(lean.mul(lean).oneMinus(), 0.02)).div(slant).clamp(1, 2.4).toVar();

  // ---- torn edges

  const streaks = look.noise.sample(vec2(
    dot(at, vec2(threadDirection(rough).y.negate(), threadDirection(rough).x)).mul(7), dot(at, threadDirection(rough)).mul(1.3),
  ).div(NOISE_CELLS)).r;
  const texel = vec2(1 / fabric.cells[0], 1 / fabric.cells[1]);
  const aliveAt = (x: Float, y: Float) => texture(fabric.cellMap, uv.add(texel.mul(vec2(x, y)))).r;
  // Threads end one by one. A closed sheet tears in one smooth line: a cubic spline over 4 x 4 cells, in four samples. The line
  // stays inside of the living cells, because a dead one is drawn out over the whole gap, and so is every step in it.
  let [low, high] = [vec2(-0.3), vec2(0.3)] as [Vec2, Vec2];
  let share: Vec2 = vec2(0.5);
  if (type === 'latex') {
    const f = fract(uv.div(texel).sub(0.5)).toVar();
    const g = f.oneMinus().toVar();
    const [w0, w2, w3] = [g.mul(g).mul(g).div(6), g.mul(g).mul(g.sub(2)).mul(0.5).add(2 / 3), f.mul(f).mul(f).div(6)];
    share = w2.add(w3).toVar();
    low = w0.div(share.oneMinus()).negate().sub(f).toVar();
    high = w3.div(share).add(1).sub(f).toVar();
  }
  const corners = [aliveAt(low.x, low.y), aliveAt(high.x, low.y), aliveAt(low.x, high.y), aliveAt(high.x, high.y)].map((node) => node.toVar());
  const alive = mix(mix(corners[0]!, corners[1]!, share.x), mix(corners[2]!, corners[3]!, share.x), share.y).toVar();  /** Points from the hole into the cloth. */
  const inward = vec2(
    corners[1]!.add(corners[3]!).sub(corners[0]!).sub(corners[2]!), corners[2]!.add(corners[3]!).sub(corners[0]!).sub(corners[1]!),
  ).toVar();
  const blotch = look.noise.sample(uv.mul(look.blotches)).r.sub(0.5).toVar();
  const speckle = look.noise.sample(uv.mul(look.blotches).mul(4)).r.sub(0.5).toVar();
  const wobble = blotch.mul(0.16);
  const left = alive.add(streaks.sub(0.5).mul(textile.fray)).add(wobble).toVar();
  /** 1 at the end of the cloth, 0 where it is whole. */
  const ending = smoothstep(0.95, 0.5, left).mul(smoothstep(0.999, 0.97, alive)).toVar();
  const softEnd = max(length(vec2(dFdx(alive), dFdy(alive))), 0.02);
  // The fringe reaches into the dead cells beside the cloth. One that hangs between two torn pieces is a long dark scrap.
  const cellHere = texture(fabric.cellMap, uv.div(texel).floor().add(0.5).mul(texel)).r;
  const pull = pulledApart(uv, look.worldSize);
  const torn = cellHere.lessThan(0.5).and(pull.x.greaterThan(SCRAP.stretched).or(pull.y.lessThan(SCRAP.pressed)));
  // A living cell of a net that is drawn out or crushed beside a hole shows a piece of its cord as a dark splinter.
  const around = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([x, y]) => aliveAt(float(x!), float(y!)));
  const scrap = type === 'fishnet' ? torn.or(min(min(around[0]!, around[1]!), min(around[2]!, around[3]!)).lessThan(0.5).and(pull.x.greaterThan(SCRAP.drawn).or(pull.y.lessThan(SCRAP.crushed)))) : torn;
  const kept = select(scrap, 0, smoothstep(softEnd.negate(), softEnd, left.sub(CUT[type === 'latex' ? 'sheet' : 'threads']))).toVar();

  const weave = weaveAt(look, type, at, pixelX, pixelY, min(own.mul(leaning).mul(mix(1, 1.25, ending)), type === 'knit' ? 1 : cloth.widest), float(0));
  const { cell, frame, far, flat, halfWidth } = weave;

  // ---- how the thread is turned

  const toViewer = normalize(view.sub(axis.mul(lean))).toVar();
  const sideways = cross(toViewer, axis).mul(front ? 1 : -1).toVar();
  const lift = dot(frame.xy, weave.outside).mul(cell.r).div(halfWidth).clamp(-1, 1).mul(textile.round).toVar();
  let normal: Vec3 = toViewer.mul(sqrt(max(lift.mul(lift).oneMinus(), 0))).add(sideways.mul(lift));
  // The end of a torn thread falls apart into strands that get thinner.
  const strands = smoothstep(-0.15, 0.2, cos(lift.mul(8).add(streaks.mul(5))).add(ending.mul(-1.5).add(0.9)));
  const whole = mix(1, strands, smoothstep(0.05, 0.3, ending).mul(far.oneMinus())).toVar();
  let shade: Float = float(1);
  const fine = max(length(pixelX), length(pixelY)).toVar();
  if (textile.fibre > 0) {
    // Two yarns twisted around each other show as slanted ridges.
    // A bent thread changes its direction, so its length is counted from the middle of the repeat.
    const place = type === 'fishnet' ? at : fract(at).sub(0.5);
    const turn = dot(place, weave.along).mul(Math.SQRT2 * 2 * Math.PI).mul(look.twists).add(asin(lift.mul(0.98)).mul(2.1)).toVar();
    const seen = smoothstep(0.45, 0.12, fine.mul(look.twists)).mul(textile.fibre).toVar();
    normal = normal.add(axis.mul(sin(turn)).mul(seen).mul(0.42));
    shade = mix(1, cos(turn).mul(0.5).add(0.5).mul(0.6).add(0.4), seen);
  }
  // The thread below lies in the shadow of the one above.
  shade = shade.mul(mix(1 - textile.depth, 1, smoothstep(0.1, 0.8, cell.g)));
  if (type === 'knit') shade = shade.mul(lift.mul(lift).mul(lift.mul(lift)).mul(-0.45).add(1));
  if (weave.knot) {
    const { share, toward, distance } = weave.knot;
    const steep = distance.clamp(0, 1).mul(0.95);
    const round = facing.mul(sqrt(steep.mul(steep).oneMinus())).add(normalize(inScene(toward)).mul(steep));
    // A knot is a wound cord: two rings around its middle.
    const wound = cos(distance.mul(9)).mul(smoothstep(0.1, 0.03, fine)).toVar();
    normal = mix(normal, round.add(normalize(inScene(toward)).mul(wound.mul(0.25))), share);
    shade = mix(shade, wound.mul(0.2).add(0.8), share);
  }

  // ---- the dense parts of lace

  const fill = type === 'lace' ? smoothstep(0.35, 0.65, cell.a).toVar() : float(0);
  let thread: Float = float(1);
  if (type === 'lace') {
    // Close satin stitches between raised cords.
    const cord = smoothstep(0.35, 0.75, cell.g);
    const stitch = sin(at.x.add(at.y).mul(2 * Math.PI * 34)).mul(smoothstep(0.018, 0.006, fine)).toVar();
    const relief = tangentU.mul(frame.x).add(tangentV.mul(frame.y)).mul(0.9);
    const satin = facing.add(relief).add(tangentU.add(tangentV).mul(stitch.mul(0.22)));
    normal = mix(normal, satin, fill);
    shade = mix(shade, mix(stitch.mul(0.15).add(0.72), 1, cord), fill);
    thread = mix(1, mix(0.8, 1, cord), fill);
  }
  if (type === 'latex') {
    // The rim of torn latex rolls up into a bead.
    const outOfHole = tangentU.mul(inward.x).add(tangentV.mul(inward.y));
    const bead = smoothstep(0.99, 0.72, alive).toVar();
    const roll = normalize(outOfHole.add(vec3(1e-5))).mul(cos(bead.mul(Math.PI)).negate()).mul(smoothstep(0, 0.25, bead));
    normal = facing.add(roll.mul(0.9));
  } else {
    normal = mix(normal, facing, flat);
    shade = mix(shade, 1 - textile.depth * 0.45, flat);
  }

  // ---- how much shows through

  // Light passes a stretched thread more easily, and crosses the cloth on a longer way when it comes from the side.
  const opaque = look.sheerness.mul(1 - SHEEREST).oneMinus();
  // The round filaments of nylon hide much more of what is behind them when they are seen from the side.
  const path = type === 'nylon' ? slant.mul(slant) : slant;
  const passes = opaque.oneMinus().max(1e-4).pow(area.mul(type === 'nylon' || type === 'latex' ? path : mix(1, slant, 0.6)).reciprocal());
  const body = select(look.sheerness.greaterThan(0.001), passes.oneMinus(), 1).toVar();
  let covered: Float = weave.cover.mul(whole);
  const [veil, veilShade] = textile.veil;
  if (veil > 0) {
    const through = float(1 - veil).pow(area.pow(1.5).mul(path).reciprocal());
    const both = covered.oneMinus().mul(through).oneMinus().toVar();
    shade = shade.mul(mix(veilShade, 1, covered.div(max(both, 1e-3))));
    covered = both;
  }

  // ---- what soaked in

  // Fibres carry pigment and water along the threads, so the edge of a stain is feathered.
  const wick = weave.along.mul(speckle).mul(0.045).add(vec2(blotch, speckle.sub(blotch)).mul(0.05));
  const stained = (share: Float) => smoothstep(0.03, 0.42, share);
  const stainAt = (place: Vec2, x: number, y: number, far: number) => texture(fabric.stainMap, place.add(vec2(x, y).mul(far).div(look.worldSize))).a.clamp(0, 1);
  const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  // The noise is larger than a speck and would tear it to shreds, and a rim would leave nothing but its outline.
  const speck = smoothstep(0.5, 0.2, AROUND.reduce<Float>((sum, [x, y]) => sum.add(stained(stainAt(uv, x, y, SPECK))), float(0)).div(4)).toVar();
  const soakedUv = uv.add(wick.mul(speck.oneMinus()).div(look.worldSize)).toVar();
  const stain = texture(fabric.stainMap, soakedUv).toVar();
  const water = texture(fabric.moistureMap, soakedUv).toVar();
  let dye: Vec3 = vec3(1).mul(look.color);
  if (maps.decal) {
    const around = fract(uv.sub(look.decalPlace.xy).add(0.5)).sub(0.5).mul(look.worldSize);
    const print = maps.decal.at(maps.decal.place(around, look.decalPlace.z));
    dye = mix(dye, print.rgb, print.a);
  }
  const amount = stain.a.clamp(0, 1);
  const pigment = stain.rgb.div(max(stain.a, 0.004)).toVar();
  const moist = smoothstep(0.02, 0.5, water.r).toVar();
  // The noise bites only where there is little pigment.
  const bite = speckle.add(streaks).sub(0.5).mul(amount.oneMinus()).mul(amount).mul(speck.oneMinus()).mul(0.9).toVar();
  // Clear water leaves no colour behind, it only darkens.
  const strength = smoothstep(0.02, 0.35, opacityOf(look.fluids, pigment)).toVar();
  const taken = stained(amount.add(bite)).mul(strength).toVar();
  // Drying carries pigment to the edge, where it stays as a dark line of the same width everywhere.
  const beside = AROUND.reduce<Float>((least, [x, y]) => min(least, stainAt(soakedUv, x, y, RIM)), float(1));
  const rim = taken.mul(max(stained(beside.add(bite)).oneMinus(), speck)).mul(moist.oneMinus()).toVar();

  // Pigment closes the fibres: a sheer thread that took it up hides more.
  const sheer = covered.mul(thread).mul(body).toVar();
  const threads = sheer.oneMinus().max(1e-4).pow(taken.mul(3.4).add(rim.mul(1.5)).add(moist.mul(type === 'knit' ? 1.1 : 0)).add(1)).oneMinus().mul(kept).toVar();
  // The middle stays a little uneven, and the rim has the colour of many layers.
  const settled = mix(pigment, dye, moist.oneMinus().mul(0.13)).mul(blotch.add(speckle).mul(0.4).add(1.1)).mul(mix(vec3(1), dye.add(0.4).min(1), 0.25)).toVar();
  const printedOn = mix(dye, mix(settled, pigment.mul(pigment.mul(0.4).add(0.2)), rim), taken).toVar();
  // Water between the fibres lets light sink in: every colour gets deeper and more saturated, light ones the most.
  const light = dot(printedOn, vec3(0.2126, 0.7152, 0.0722));
  const deep = printedOn.max(1e-4).pow(vec3(1.6)).mul(mix(1, 0.62, smoothstep(0.02, 0.5, light)));
  const fibre = mix(printedOn, deep, moist).mul(shade);

  // ---- the film on top

  const film = texture(fabric.filmMap, uv).toVar();
  // Film hangs in small openings and leaves large ones free.
  const clearance = openingClearance(cell.r, cell.a, type, look.netSize, contractWidth, strainU, strainV);
  const closes = smoothstep(clearance.mul(0.45), clearance.mul(0.45).add(0.0025), film.a.mul(kept));
  const wet = smoothstep(0.0004, 0.002, film.a).mul(closes).mul(kept).toVar();
  const filmColor = film.rgb.div(max(film.a, 1e-4)).toVar();
  // As opaque as the fluid itself: ink hides the threads, water only tints them.
  const opacity = opacityOf(look.fluids, filmColor).toVar();
  const filmShare = exp(film.a.mul(opacity.pow(5.5)).mul(-2400)).oneMinus().mul(wet).toVar();
  const clear = filmColor.max(0.02).pow(vec3(film.a.mul(opacity.mul(2.6).min(1).mul(0.94).add(0.06)).mul(60).min(opacity.mul(2.6).add(0.15).min(1.2)).mul(wet)));
  const cover = threads.oneMinus().mul(filmShare.oneMinus()).oneMinus().toVar();
  const color = mix(fibre.mul(clear), filmColor, filmShare.div(max(cover, 1e-3)).min(1));
  const dry = mix(textile.roughness[0], textile.roughness[1], look.sheen);
  // Highlights of single threads melt into a wide one.
  const roughness = mix(dry, max(dry, 0.55), type === 'latex' ? 0 : far);
  const wetness = max(moist.mul(0.85), wet).toVar();
  const gloss = water.g.clamp(0, 1);
  // The film is flat between the threads and swells a little over them.
  const swell = normalize(mix(normal, facing, wet.mul(mix(0.55, 0.95, max(filmShare, smoothstep(0.002, 0.008, film.a)))))).toVar();
  // A wet thread that turns within a pixel would sparkle: its highlight gets as wide as that turn.
  const turnX = dFdx(swell);
  const turnY = dFdy(swell);
  const spread = dot(turnX, turnX).add(dot(turnY, turnY)).mul(0.5).min(0.36).mul(wetness);
  const smoothness = mix(roughness, mix(0.34, 0.16, gloss), wetness);
  return {
    color, cover, facing, wet,
    normal: swell,
    // The square of roughness is what adds up.
    roughness: smoothness.pow(4).add(spread).pow(0.25),
    specular: mix(textile.specular, 0.85, wetness),
    fuzz: look.sheen.mul(textile.fuzz[0]).mul(wetness.oneMinus()),
    fuzzRoughness: float(textile.fuzz[1]),
    occlusion: shade,
    curl: cloth.damage,
    // For the drawn style, which cuts these into flat areas.
    dye, pigment, film, filmColor, opacity, threads, kept, far, body, closes, cut: select(scrap, 0, alive.add(wobble)), taken, rim,
    moist, relief: shade, view, outward,
  };
}
