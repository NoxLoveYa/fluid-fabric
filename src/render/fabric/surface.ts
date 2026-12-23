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
import type { Decal } from '../scene/decal';
import { NOISE_CELLS, TEXTILES, type FabricLook } from './look';
import { openingClearance, threadCoverage, threadDirection, threadHalfWidth } from './weave';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** Sheerness 1 leaves this much of a thread. */
const SHEEREST = 0.12;
/** The knot of a fishnet is this many times as wide as its cord. */
const KNOT = 2.1;
/** Area that a knot adds to its two cords, in squares of half the width of a cord. */
const KNOT_AREA = 1.5;
/** Film of this thickness lets a third of the light through. */
const FILM_DEPTH = 0.0035;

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
export function weaveAt(look: FabricLook, type: FabricType, at: Vec2, pixelX: Vec2, pixelY: Vec2, halfWidth: Float, blur: Float) {
  const cell = look.tile.sample(at).grad(pixelX, pixelY).toVar();
  const frame = look.frame.sample(at).grad(pixelX, pixelY).mul(2).sub(1).toVar();
  const along = threadDirection(frame.zw).toVar();
  const outside = vec2(along.y.negate(), along.x);
  const half = length(vec2(dot(pixelX, outside), dot(pixelY, outside))).mul(0.5).add(blur).mul(look.steepness).max(1e-4).toVar();
  const widest = max(length(pixelX), length(pixelY)).mul(0.5).add(blur).mul(look.steepness);
  /** 1 where the threads are too fine to see one by one. */
  const far = smoothstep(0.22, 0.6, widest).toVar();
  const mean = look.coverage.sample(vec2(halfWidth.mul(63).add(0.5).div(64), 0.5)).r;

  let cover = threadCoverage(cell.r, halfWidth, half);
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
    cover = max(cover, share);
    knot = { share: smoothstep(1.05, 0.7, distance.div(size)), toward: from.div(max(length(from), 1e-4)), distance: distance.div(size) };
    all = mean.add(halfWidth.mul(halfWidth).mul(KNOT_AREA / 2)).min(1);
  }
  return { cell, frame, along, outside, half, far, knot, cover: mix(cover, all, far).toVar() };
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

  const rough = look.frame.sample(at).grad(pixelX, pixelY).zw.mul(2).sub(1);
  const threadLine = inScene(threadDirection(rough)).toVar();
  const pulled = length(threadLine).toVar();
  const axis = threadLine.div(pulled).toVar();
  // The contract lets threads thin out by the mean stretch. A thread that is pulled along its own length gets thinner
  // by that length, and the cloth beside it opens by the rest of the area.
  const contractWidth = threadHalfWidth(look.thickness, strainU, strainV).toVar();
  const own = look.thickness.div(sqrt(pulled).mul(area.div(pulled))).clamp(contractWidth.mul(0.3), contractWidth.mul(1.3));
  // Round threads do not get narrower when the cloth is seen from the side, but the gaps between them do.
  const lean = dot(view, axis).toVar();
  const leaning = sqrt(max(lean.mul(lean).oneMinus(), 0.02)).div(slant).clamp(1, 5).toVar();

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
  const wobble = look.noise.sample(at.mul(2.3 / NOISE_CELLS)).r.sub(0.5).mul(0.16);
  const left = alive.add(streaks.sub(0.5).mul(textile.fray)).add(wobble).toVar();
  /** 1 at the end of the cloth, 0 where it is whole. */
  const ending = smoothstep(0.95, 0.5, left).mul(smoothstep(0.999, 0.97, alive)).toVar();
  const softEnd = max(length(vec2(dFdx(alive), dFdy(alive))), 0.02);
  const kept = smoothstep(softEnd.negate(), softEnd, left.sub(0.5)).toVar();

  // Torn threads thin out toward their end.
  const halfWidth = min(own.mul(leaning).mul(mix(1, 0.4, ending)), 1).toVar();
  const weave = weaveAt(look, type, at, pixelX, pixelY, halfWidth, float(0));
  const { cell, frame, far } = weave;

  // ---- how the thread is turned

  const toViewer = normalize(view.sub(axis.mul(lean))).toVar();
  const sideways = cross(toViewer, axis).mul(front ? 1 : -1).toVar();
  const lift = dot(frame.xy, weave.outside).mul(cell.r).div(halfWidth).clamp(-1, 1).mul(textile.round).toVar();
  let normal: Vec3 = toViewer.mul(sqrt(max(lift.mul(lift).oneMinus(), 0))).add(sideways.mul(lift));
  let shade: Float = float(1);
  const fine = max(length(pixelX), length(pixelY)).toVar();
  if (textile.fibre > 0) {
    // Two yarns twisted around each other show as slanted ridges.
    const turn = dot(at, weave.along).mul(Math.SQRT2 * 2 * Math.PI).mul(look.twists).add(asin(lift.mul(0.98)).mul(1.5)).toVar();
    const seen = smoothstep(0.45, 0.12, fine.mul(look.twists)).mul(textile.fibre).toVar();
    normal = normal.add(axis.mul(sin(turn)).mul(seen).mul(0.42));
    shade = mix(1, cos(turn).mul(0.5).add(0.5).mul(0.55).add(0.45), seen);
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
    normal = mix(normal, facing, far);
    shade = mix(shade, 1 - textile.depth * 0.45, far);
  }

  // ---- how much shows through

  // Light passes a stretched thread more easily, and crosses the cloth on a longer way when it comes from the side.
  const opaque = look.sheerness.mul(1 - SHEEREST).oneMinus();
  const passes = opaque.oneMinus().max(1e-4).pow(area.mul(mix(1, slant, type === 'latex' ? 1 : 0.6)).reciprocal());
  const body = select(look.sheerness.greaterThan(0.001), passes.oneMinus(), 1).toVar();
  const threads = weave.cover.mul(thread).mul(body).mul(kept).toVar();

  // ---- what soaked in, and the film on top

  // Fibres carry pigment and water along the threads, so the edge of a stain is feathered.
  const wick = weave.along.mul(look.noise.sample(at.mul(vec2(5.1, 3.7)).div(NOISE_CELLS)).r.sub(0.5))
    .add(look.noise.sample(at.mul(1.7 / NOISE_CELLS).add(0.37)).r.sub(0.5));
  const soakedUv = uv.add(wick.mul(0.022).div(look.worldSize)).toVar();
  const stain = texture(fabric.stainMap, soakedUv).toVar();
  const water = texture(fabric.moistureMap, soakedUv).toVar();
  const film = texture(fabric.filmMap, uv).toVar();
  let dye: Vec3 = look.color;
  if (maps.decal) {
    const around = fract(uv.sub(look.decalPlace.xy).add(0.5)).sub(0.5).mul(look.worldSize);
    const print = maps.decal.at(maps.decal.place(around, look.decalPlace.z));
    dye = mix(look.color, print.rgb, print.a);
  }
  const amount = stain.a.clamp(0, 1);
  const pigment = stain.rgb.div(max(stain.a, 0.004));
  // The noise bites more where there is little pigment.
  const taken = smoothstep(0.04, 0.62, amount.add(streaks.sub(0.5).mul(amount.oneMinus()).mul(amount).mul(1.6))).toVar();
  const moist = water.r.clamp(0, 1).toVar();
  const fibre = mix(dye, pigment.mul(mix(vec3(0.9), dye.add(0.35).min(1), 0.35)), taken).mul(shade).mul(moist.mul(-0.42).add(1));

  // Film hangs in small openings and leaves large ones free.
  const clearance = openingClearance(cell.r, cell.a, type, look.netSize, contractWidth, strainU, strainV).mul(look.steepness.reciprocal().mul(2));
  const closes = smoothstep(clearance.mul(0.45), clearance.mul(0.45).add(0.0025), film.a.mul(kept));
  const wet = smoothstep(0.0004, 0.002, film.a).mul(closes).mul(kept).toVar();
  const filmShare = exp(film.a.div(-FILM_DEPTH)).oneMinus().mul(wet).toVar();
  const cover = threads.oneMinus().mul(filmShare.oneMinus()).oneMinus().toVar();
  const color = mix(fibre, film.rgb.div(max(film.a, 1e-4)), filmShare.div(max(cover, 1e-3)).min(1));

  const dry = mix(textile.roughness[0], textile.roughness[1], look.sheen);
  // Highlights of single threads melt into a wide one.
  const roughness = mix(dry, max(dry, 0.55), type === 'latex' ? 0 : far);
  const wetness = max(moist.mul(0.75), wet).toVar();
  const gloss = water.g.clamp(0, 1);
  return {
    color, cover, facing, wetness,
    normal: normalize(mix(normal, facing, wet.mul(0.8))),
    roughness: mix(roughness, mix(0.3, 0.09, gloss), wetness),
    specular: mix(textile.specular, 1, wetness),
    fuzz: look.sheen.mul(textile.fuzz[0]).mul(wetness.oneMinus()),
    fuzzRoughness: float(textile.fuzz[1]),
    occlusion: shade,
    curl: cloth.damage,
  };
}
