// Particles and strings as flat quads. Every pixel casts a ray at the ellipsoid or capsule behind it, so the shapes are
// exact at any size.

import {
  AddEquation, BufferAttribute, CustomBlending, DoubleSide, InstancedBufferGeometry, Mesh, MeshBasicNodeMaterial, NodeMaterial, OneFactor, type Node, type Texture,
} from 'three/webgpu';
import {
  attribute, cameraFar, cameraNear, cameraPosition, cameraViewMatrix, cross, Discard, dot, float, Fn, interleavedGradientNoise, int, ivec2, length, max, min, mix,
  normalize, positionGeometry, positionWorld, screenCoordinate, screenUV, select, smoothstep, sqrt, texture, varying, vec2, vec3, vec4, viewZToPerspectiveDepth,
} from 'three/tsl';
import type { InstancedOutputs, ParticleOutputs, SegmentOutputs } from '../../contracts/simulation';
import { hidesOf, shadeOf, type FluidLook } from './look';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;
type Vec4 = Node<'vec4'>;
export type InstancedMesh = Mesh<InstancedBufferGeometry>;

/** Neighbours overlap, so each shape adds only this share of its depth to the thickness. */
const SHARE = { particle: 0.42, string: 0.6 } as const;

/** What lies this far behind the surface belongs to another strand. */
const ANOTHER = [0.035, 0.06] as const;

/** Another fluid this far behind the surface, in spacings, does not colour it as far as the one in front is opaque. */
const UNDER = [0.2, 1.4] as const;

/** A particle with less than this radius, over the spacing, is a speck. */
const SPECK = [0.36, 0.5] as const;
/**
 * The same for a string. A thick one is the neck of a drop, and the blur joins it to the drop. This lies where the widest blur
 * leaves the outline in its place: a thinner string would shrink under it, and jump back where it gets its exact form.
 */
const NECK = [1.6, 2.8] as const;

/**
 * What the raw picture holds next to the distance: 1 plus the index of the fluid, and a fraction that tells what the blur
 * may do. A particle of a body has 0.5 and a speck 0, which keeps its exact form. A thin string has 0.75: it keeps its form
 * as well, and the blur sees it too, which rounds the place where it leaves a drop. A thick string has 0.5, like a body.
 */
const tagOf = (shape: Shape, look: FluidLook, radius = shape.radius, cover: Float = float(1)) =>
  shape.fluid.add(1).add(shape.share === SHARE.string ? smoothstep(...NECK, radius.div(look.spacing)).oneMinus().mul(cover).mul(0.25).add(0.5) : smoothstep(...SPECK, radius.div(look.spacing)).mul(0.5));
export const fluidOf = (tag: Float) => int(tag.floor().sub(0.5));
/** How much the blur sees of a place, and how much of it keeps its exact form. */
export const blurredOf = (tag: Float) => tag.fract().mul(2).min(1);
export const exactOf = (tag: Float) => select(tag.fract().greaterThan(0.5), tag.fract().sub(0.5).mul(4), tag.fract().mul(2).oneMinus());

/** What the passes need from a shape. All vectors are in the scene. */
interface Shape {
  /** Corner of the quad, when the shape is seen from this direction. */
  corner(toEye: Vec3, grow?: Float): Vec3;
  /** Distances from the point `from` to the near and the far surface along the ray. The first is larger when it misses. */
  hit(from: Vec3, ray: Vec3): Vec2;
  /** What of it counts for the thickness, where shapes that follow on each other would count twice. */
  counted?(from: Vec3, ray: Vec3, hit: Vec2): Vec2;
  readonly radius: Float;
  /** The radius at the place that the last `hit` found, where it changes along the shape. */
  radiusAt?(at: Vec3): Float;
  readonly fluid: Float;
  readonly share: number;
}

/** One quad per instance, as the indirect arguments of the simulation expect. */
function quads(outputs: InstancedOutputs, buffers: Record<string, BufferAttribute>): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  for (const [name, buffer] of Object.entries(buffers)) geometry.setAttribute(name, buffer);
  // With drawArgs the GPU decides how many are drawn, but three.js skips a mesh whose own count is 0.
  geometry.instanceCount = outputs.drawArgs ? outputs.maxCount : outputs.count;
  if (outputs.drawArgs) geometry.setIndirect(outputs.drawArgs);
  return geometry;
}

export const particleQuads = (fluid: ParticleOutputs) => quads(fluid, { centre: fluid.position, axis: fluid.axis, velocity: fluid.velocity });
export const stringQuads = (strings: SegmentOutputs) => quads(strings, { endA: strings.a, endB: strings.b });

const flat = <T extends Node>(node: T) => varying(node as unknown as Vec4).setInterpolation('flat') as unknown as T;

/** Entry and exit of a ray with a surface of second degree. */
const roots = (a: Float, b: Float, c: Float): Vec2 => {
  const inside = b.mul(b).sub(a.mul(c)).toVar();
  const root = sqrt(max(inside, 0));
  return select(inside.lessThan(0), vec2(1, -1), vec2(b.negate().sub(root), b.negate().add(root)).div(a));
};

export function particleShape(): Shape {
  const centre = attribute('centre', 'vec4');
  const axis = attribute('axis', 'vec4');
  const ratio = axis.w.clamp(0.2, 4);
  // A rod is longer and a little thinner, a disc is flatter and a little wider, so that neighbours keep overlapping.
  const across = centre.w.mul(select(ratio.lessThan(1), 1.18, max(ratio.inverseSqrt(), 0.86)));
  const along = centre.w.mul(ratio);
  const [middle, line] = [flat(centre.xyz), flat(axis.xyz)];
  const [wide, long] = [flat(across), flat(along)];
  return {
    radius: flat(centre.w), fluid: attribute('velocity', 'vec4').w, share: SHARE.particle,
    corner(toEye, grow = float(0)) {
      const seen = axis.xyz.sub(toEye.mul(dot(axis.xyz, toEye))).toVar();
      const share = length(seen).toVar();
      const right = select(share.greaterThan(0.01), seen.div(max(share, 1e-4)), normalize(cross(toEye, vec3(0.31, 0.2, 0.93))));
      const up = cross(toEye, right);
      const reach = sqrt(along.mul(along).mul(share.mul(share)).add(across.mul(across).mul(share.mul(share).oneMinus())));
      const at = positionGeometry.xy;
      return centre.xyz.add(right.mul(at.x.mul(reach.mul(1.03).add(grow)))).add(up.mul(at.y.mul(across.mul(1.03).add(grow))));
    },
    hit(from, ray) {
      const squash = long.reciprocal().sub(wide.reciprocal());
      const unit = (v: Vec3) => v.div(wide).add(line.mul(dot(line, v).mul(squash)));
      const o = unit(from.sub(middle)).toVar();
      const d = unit(ray).toVar();
      return roots(dot(d, d), dot(o, d), dot(o, o).sub(1));
    },
  };
}

/** The fourth number of the far end holds the fluid, and in its fraction the radius there. See docs/DATA-LAYOUTS.md. */
const FAR_SHARE = 0.998;

/** A cone with round ends: everything between two balls that may differ in size. */
export function stringShape(look: FluidLook): Shape {
  const endA = attribute('endA', 'vec4');
  const endB = attribute('endB', 'vec4');
  const fluid = endB.w.floor();
  const part = endB.w.sub(fluid).div(FAR_SHARE).min(0.99).toVar();
  const far = select(part.greaterThan(0), endA.w.mul(part).div(part.oneMinus()), endA.w);
  // Thinner than this, a thread would break into dots, here or in the thickness, which has half the size.
  const pixel = length(look.eye.sub(endA.xyz)).mul(look.tangent.y).mul(2).div(look.size.y);
  const seen = (radius: Float) => max(radius, pixel.mul(endA.w.sign())).toVar();
  const [nearRadius, farRadius] = [seen(endA.w), seen(far)];
  const [a, b, ends] = [flat(endA.xyz), flat(endB.xyz), flat(vec2(nearRadius, farRadius))];
  const [ra, rb] = [ends.x, ends.y];
  const alongOf = (at: Vec3) => dot(at.sub(a), b.sub(a)).div(max(dot(b.sub(a), b.sub(a)), 1e-10)).clamp(0, 1);
  return {
    radius: max(ra, rb), fluid: flat(fluid), share: SHARE.string,
    radiusAt: (at) => mix(ra, rb, alongOf(at)),
    corner(toEye, grow = float(0)) {
      const span = endB.xyz.sub(endA.xyz).toVar();
      const line = span.sub(toEye.mul(dot(span, toEye))).toVar();
      const size = length(line).toVar();
      const right = select(size.greaterThan(1e-5), line.div(max(size, 1e-6)), normalize(cross(toEye, vec3(0.31, 0.2, 0.93))));
      const up = cross(toEye, right);
      const at = positionGeometry.xy;
      const round = max(nearRadius, farRadius).mul(1.03).add(grow);
      return mix(endA.xyz, endB.xyz, 0.5).add(right.mul(at.x.mul(size.mul(0.5).add(round)))).add(up.mul(at.y.mul(round)));
    },
    hit(from, ray) {
      // The shape is convex, so the ray is inside from the first to the last place where it meets one of its three parts.
      const ball = (centre: Vec3, r: Float) => {
        const o = from.sub(centre).toVar();
        return roots(float(1), dot(ray, o), dot(o, o).sub(r.mul(r))).toVar();
      };
      const [one, other] = [ball(a, ra), ball(b, rb)];
      const [ba, oa, thinner] = [b.sub(a).toVar(), from.sub(a).toVar(), ra.sub(rb).toVar()];
      const [m0, m1, m2, m3] = [max(dot(ba, ba), 1e-10).toVar(), dot(ba, oa).toVar(), dot(ba, ray).toVar(), dot(ray, oa)];
      const slope = m0.sub(thinner.mul(thinner)).toVar();
      const k2 = slope.sub(m2.mul(m2)).toVar();
      const k1 = slope.mul(m3).sub(m1.mul(m2)).add(m2.mul(thinner).mul(ra)).toVar();
      const k0 = slope.mul(dot(oa, oa)).sub(m1.mul(m1)).add(m1.mul(thinner).mul(ra).mul(2)).sub(m0.mul(ra).mul(ra));
      const inside = k1.mul(k1).sub(k0.mul(k2)).toVar();
      const root = sqrt(max(inside, 0)).toVar();
      const divisor = select(k2.abs().lessThan(1e-12), 1e-12, k2).toVar();
      const [first, last] = [root.negate().sub(k1).div(divisor).toVar(), root.sub(k1).div(divisor).toVar()];
      const between = (t: Float) => {
        const y = m1.sub(ra.mul(thinner)).add(t.mul(m2)).toVar();
        return inside.greaterThan(0).and(y.greaterThan(0)).and(y.lessThan(slope));
      };
      const [firstFits, lastFits] = [between(first), between(last)];
      const enter = (fits: Node<'bool'>, t: Float) => select(fits, t, 1e6);
      const leave = (fits: Node<'bool'>, t: Float) => select(fits, t, -1e6);
      const fits = (pair: Vec2) => pair.x.lessThanEqual(pair.y);
      const near = min(min(enter(fits(one), one.x), enter(fits(other), other.x)), min(enter(firstFits, first), enter(lastFits, last)));
      const away = max(max(leave(fits(one), one.y), leave(fits(other), other.y)), max(leave(firstFits, first), leave(lastFits, last)));
      return vec2(near, away);
    },
    counted(from, ray, hit) {
      // Only what lies between the two ends. The next piece begins there.
      const [ba, oa] = [b.sub(a).toVar(), from.sub(a)];
      const speed = dot(ba, ray).toVar();
      const divisor = select(speed.abs().lessThan(1e-9), 1e-9, speed).toVar();
      const [s, e] = [dot(ba, oa).negate().div(divisor).toVar(), dot(ba, ba).sub(dot(ba, oa)).div(divisor).toVar()];
      const start = max(hit.x, min(s, e)).toVar();
      return vec2(start, max(start, min(hit.y, max(s, e))));
    },
  };
}

/** Ray of this pixel, and what it hits. */
function cast(shape: Shape) {
  const ray = normalize(positionWorld.sub(cameraPosition)).toVar();
  return { ray, hit: shape.hit(positionWorld, ray).toVar() };
}

/** Turns the quad to the camera. */
const facing = (shape: Shape, middle: Vec3, grow?: Float) => shape.corner(normalize(cameraPosition.sub(middle)), grow);
const middleOf = (shape: Shape) => (shape.share === SHARE.particle ? attribute('centre', 'vec4').xyz : mix(attribute('endA', 'vec4').xyz, attribute('endB', 'vec4').xyz, 0.5));

/** Writes the distance to the nearest surface along the view, and the tag of `tagOf`. */
export function depthMaterial(shape: Shape, look: FluidLook): NodeMaterial {
  const material = new NodeMaterial();
  material.name = 'fluid-depth';
  material.positionNode = facing(shape, middleOf(shape));
  const away = () => {
    const { ray, hit } = cast(shape);
    return { ray, hit, z: cameraViewMatrix.mul(vec4(positionWorld.add(ray.mul(hit.x)), 1)).z };
  };
  material.depthNode = viewZToPerspectiveDepth(away().z, cameraNear, cameraFar);
  const alike = shape.radiusAt ? null : flat(tagOf(shape, look));
  material.fragmentNode = Fn(() => {
    const { ray, hit, z } = away();
    Discard(hit.x.greaterThan(hit.y));
    if (alike) return vec4(z.negate(), alike, 0, 1);
    const radius = shape.radiusAt!(positionWorld.add(ray.mul(hit.x))).toVar();
    // The exact form gets a smooth edge from how far inside of it the ray passes, which the way through it tells. A thread of
    // two pixels has nothing to give away.
    const pixel = z.negate().mul(look.tangent.y).mul(2).div(look.size.y).toVar();
    const half = hit.y.sub(hit.x).mul(0.5).toVar();
    const inside = radius.sub(sqrt(max(radius.mul(radius).sub(half.mul(half)), 0))).div(pixel);
    const tag = tagOf(shape, look, radius, inside.add(float(3).sub(radius.div(pixel)).mul(0.25).clamp(0, 0.5)).clamp(0, 1));
    return vec4(z.negate(), tag, 0, 1);
  })();
  return material;
}

/**
 * The object, drawn before the shapes: 0 for no fluid, with its own distance. Fluid that touches the object reaches a little
 * into it, so its depth lies one particle farther away.
 */
export function objectMaterial(sceneDistance: () => Float, look: FluidLook): NodeMaterial {
  const material = new NodeMaterial();
  material.name = 'fluid-object';
  material.vertexNode = vec4(positionGeometry.xy, 0, 1);
  material.depthNode = viewZToPerspectiveDepth(sceneDistance().add(look.spacing).negate(), look.planes.x, look.planes.y);
  material.fragmentNode = vec4(sceneDistance(), 0, 0, 1);
  return material;
}

function adding(name: string): NodeMaterial {
  const material = new NodeMaterial();
  material.name = name;
  Object.assign(material, {
    transparent: true, depthTest: false, depthWrite: false, forceSinglePass: true, blending: CustomBlending, blendEquation: AddEquation,
    blendSrc: OneFactor, blendDst: OneFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneFactor,
  });
  return material;
}

/**
 * Sums the way that light takes through each of the four fluids. `raw` is the picture of the depth pass. It hides what
 * is behind the object, and what is behind another strand or another fluid as far as the one in front is opaque.
 */
export function thicknessMaterial(shape: Shape, raw: Texture, look: FluidLook): NodeMaterial {
  const material = adding('fluid-thickness');
  material.positionNode = facing(shape, middleOf(shape));
  const index = int(shape.fluid.add(0.5));
  const which = flat(vec4(index.equal(0).select(1, 0), index.equal(1).select(1, 0), index.equal(2).select(1, 0), index.equal(3).select(1, 0)));
  material.fragmentNode = Fn(() => {
    const { ray, hit } = cast(shape);
    const z = cameraViewMatrix.mul(vec4(positionWorld, 1)).z.negate();
    const front = texture(raw).load(ivec2(screenUV.mul(look.size))).rg.toVar();
    // Without fluid, the picture of the depth holds the object. A thin thread may lie between two of its pixels.
    Discard(hit.x.greaterThan(hit.y).or(front.y.lessThan(0.5).and(z.sub(look.spacing).greaterThan(front.x))));
    const first = fluidOf(max(front.y, 1)).toVar();
    const behind = z.sub(front.x).toVar();
    const covered = max(smoothstep(...ANOTHER, behind), first.equal(flat(index)).select(0, smoothstep(...UNDER, behind.div(look.spacing))));
    const hidden = front.y.lessThan(0.5).select(0, covered.mul(hidesOf(look, first)));
    const way = shape.counted ? shape.counted(positionWorld, ray, hit).toVar() : hit;
    return which.mul(way.y.sub(way.x).mul(shape.share)).mul(hidden.oneMinus());
  })();
  return material;
}

/** Sums distance and radius over a coarse picture. Every shape covers at least one pixel of it. */
export function coarseMaterial(shape: Shape, look: FluidLook): NodeMaterial {
  const material = adding('fluid-coarse');
  const middle = middleOf(shape);
  const pixel = length(cameraPosition.sub(middle)).mul(look.tangent.y).mul(2).div(look.size.y.mul(0.25));
  material.positionNode = facing(shape, middle, pixel.mul(0.5));
  const z = varying(cameraViewMatrix.mul(vec4(middle, 1)).z.negate());
  // Near and far strands differ in distance by far less than this scale, and half floats have to hold the sum.
  // This radius sets the width of the blur. A strand is smooth already, and a blur as wide as itself would eat it.
  const radius = shape.share === SHARE.string ? min(shape.radius, look.spacing.mul(0.6)) : shape.radius;
  material.fragmentNode = vec4(z, radius.mul(64), 1, 1).mul(1 / 16);
  return material;
}

/** In the drawn style a fluid throws a whole shadow or none. This is how dark it has to be. */
const DRAWN_SHADOW = 0.3;

/** Casts the shadow of the fluid. Clear fluid lets part of the light through, as a dither that the soft shadow hides. */
export function shadowMaterial(shape: Shape, look: FluidLook): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ side: DoubleSide });
  material.name = 'fluid-shadow';
  material.positionNode = shape.corner(look.toLight);
  const body = flat(look.body.element(int(shape.fluid.add(0.5))).w);
  const at = varying(positionGeometry.xy);
  material.maskShadowNode = dot(at, at).lessThan(1).and(look.hard.greaterThan(0).select(DRAWN_SHADOW, interleavedGradientNoise(screenCoordinate.xy)).lessThan(shadeOf(body)));
  return material;
}

/** Keeps the place of a texel inside of the texture. */
export function within(at: Node<'ivec2'>, last: Node<'ivec2'>): Node<'ivec2'> {
  // The types of three.js know min and max for floats only.
  const [a, b, zero] = [at, last, ivec2(0)] as unknown as readonly [Vec2, Vec2, Vec2];
  return max(min(a, b), zero) as unknown as Node<'ivec2'>;
}

/** Distance along the view of what a depth texture holds at this place on the screen. */
export function distanceAt(depth: Texture, pixel: Node<'ivec2'>, planes: Vec2): Float {
  const stored = texture(depth).load(pixel).r;
  return planes.x.mul(planes.y).div(planes.y.sub(stored.mul(planes.y.sub(planes.x))));
}
