// What one point of the fabric looks like: which share of the pixel is thread, how the thread is turned, what soaked in.
//
// Lengths "in tiles" are repeats of the weave. Lengths "in R" are in the unit of tile channel R.

import type { Node } from 'three/webgpu';
import {
  abs, asin, attribute, cameraPosition, cos, cross, dFdx, dFdy, dot, exp, float, fract, length, max, min, mix,
  normalize, positionWorld, select, sin, smoothstep, sqrt, texture, varying, vec2, vec3,
} from 'three/tsl';
import { FLUID_IDS, type FabricType } from '../../contracts/settings';
import type { FabricOutputs } from '../../contracts/simulation';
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
/** Film of this thickness lets a third of the light through when the fluid is opaque. */
const FILM_DEPTH = 0.0028;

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

/** The film does not store which fluid it is, but its colour tells how clear it must be. */
function absorption(look: FabricLook, color: Vec3): Float {
  let sum: Float = float(0);
  let weights: Float = float(1e-6);
  for (let i = 0; i < FLUID_IDS.length; i++) {
    const fluid = look.fluids.element(i);
    const off = fluid.xyz.sub(color);
    const weight = exp(dot(off, off).mul(-24));
    sum = sum.add(weight.mul(fluid.w));
    weights = weights.add(weight);
  }
  return sum.div(weights).sub(0.02).max(0);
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
  const aliveAt = (x: number, y: number) => texture(fabric.cellMap, uv.add(texel.mul(vec2(x, y)))).r;
  const corners = [aliveAt(-0.3, -0.3), aliveAt(0.3, -0.3), aliveAt(-0.3, 0.3), aliveAt(0.3, 0.3)].map((node) => node.toVar());
  const alive = corners.reduce<Float>((sum, node) => sum.add(node), float(0)).div(4).toVar();
  /** Points from the hole into the cloth. */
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
  const kept = smoothstep(softEnd.negate(), softEnd, left.sub(0.5)).toVar();

  const weave = weaveAt(look, type, at, pixelX, pixelY, min(own.mul(leaning).mul(mix(1, 1.25, ending)), 1), float(0));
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
    const bead = smoothstep(0.98, 0.55, alive).toVar();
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
  const threads = covered.mul(thread).mul(body).mul(kept).toVar();

  // ---- what soaked in, and the film on top

  // Fibres carry pigment and water along the threads, so the edge of a stain is feathered.
  const wick = weave.along.mul(speckle).mul(0.045).add(vec2(blotch, speckle.sub(blotch)).mul(0.05));
  const soakedUv = uv.add(wick.div(look.worldSize)).toVar();
  const stain = texture(fabric.stainMap, soakedUv).toVar();
  const water = texture(fabric.moistureMap, soakedUv).toVar();
  const film = texture(fabric.filmMap, uv).toVar();
  let dye: Vec3 = vec3(1).mul(look.color);
  if (maps.decal) {
    const around = fract(uv.sub(look.decalPlace.xy).add(0.5)).sub(0.5).mul(look.worldSize);
    const print = maps.decal.at(maps.decal.place(around, look.decalPlace.z));
    dye = mix(dye, print.rgb, print.a);
  }
  const amount = stain.a.clamp(0, 1);
  const pigment = stain.rgb.div(max(stain.a, 0.004));
  // The noise bites more where there is little pigment.
  const taken = smoothstep(0.02, 0.8, amount.add(speckle.add(streaks).sub(0.5).mul(amount.oneMinus()).mul(amount).mul(1.7)))
    // Clear water leaves no colour behind, it only darkens.
    .mul(absorption(look, pigment).mul(5).clamp(0.04, 1)).toVar();
  // Drying pushes pigment to the rim and leaves the middle a little uneven.
  const rim = smoothstep(0.15, 0.4, amount).mul(smoothstep(0.75, 0.4, amount));
  const density = blotch.add(speckle).mul(0.35).sub(rim.mul(0.35)).add(0.95);
  const moist = water.r.clamp(0, 1).toVar();
  const fibre = mix(dye, pigment.mul(density).mul(mix(vec3(0.9), dye.add(0.35).min(1), 0.35)), taken).mul(shade)
    // Water between the fibres lets light sink in, which deepens the colour as well.
    .mul(mix(vec3(1), dye.mul(0.7).add(0.3), moist));

  // Film hangs in small openings and leaves large ones free.
  const clearance = openingClearance(cell.r, cell.a, type, look.netSize, contractWidth, strainU, strainV);
  const closes = smoothstep(clearance.mul(0.45), clearance.mul(0.45).add(0.0025), film.a.mul(kept));
  const wet = smoothstep(0.0004, 0.002, film.a).mul(closes).mul(kept).toVar();
  const filmColor = film.rgb.div(max(film.a, 1e-4)).toVar();
  const filmShare = exp(film.a.mul(absorption(look, filmColor)).div(-FILM_DEPTH)).oneMinus().mul(wet).toVar();
  const cover = threads.oneMinus().mul(filmShare.oneMinus()).oneMinus().toVar();
  const color = mix(fibre, filmColor, filmShare.div(max(cover, 1e-3)).min(1));

  const dry = mix(textile.roughness[0], textile.roughness[1], look.sheen);
  // Highlights of single threads melt into a wide one.
  const roughness = mix(dry, max(dry, 0.55), type === 'latex' ? 0 : far);
  const wetness = max(moist.mul(0.75), wet).toVar();
  const gloss = water.g.clamp(0, 1);
  return {
    color, cover, facing, wet,
    // The film is flat between the threads and swells a little over them.
    normal: normalize(mix(normal, facing, wet.mul(weave.cover.mul(-0.15).add(1)))),
    roughness: mix(roughness, mix(0.3, 0.09, gloss), wetness),
    specular: mix(textile.specular, max(filmShare, textile.specular * 0.8), wetness),
    fuzz: look.sheen.mul(textile.fuzz[0]).mul(wetness.oneMinus()),
    fuzzRoughness: float(textile.fuzz[1]),
    occlusion: shade,
    curl: cloth.damage,
    // For the drawn style, which cuts these into flat areas.
    dye, pigment, film, filmColor, threads, kept, far, body, closes, cut: alive.add(wobble), amount: amount.add(speckle.mul(amount.oneMinus()).mul(amount).mul(0.9)),
    moist, relief: shade, view, outward,
  };
}
