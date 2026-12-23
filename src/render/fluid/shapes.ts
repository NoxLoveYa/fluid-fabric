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
/** The same for a string. A thick one is the neck of a drop: its segments have one radius each, and the blur removes the steps. */
const NECK = [0.7, 1.3] as const;

/**
 * What the raw picture holds next to the distance: 1 plus the index of the fluid, and a fraction that tells what the blur
 * may do. A particle of a body has 0.5 and a speck 0, which keeps its exact form. A thin string has 0.75: it keeps its form
 * as well, and the blur sees it too, which rounds the place where it leaves a drop. A thick string has 0.5, like a body.
 */
const tagOf = (shape: Shape, look: FluidLook) =>
  shape.fluid.add(1).add(shape.share === SHARE.string ? smoothstep(...NECK, shape.radius.div(look.spacing)).oneMinus().mul(0.25).add(0.5) : smoothstep(...SPECK, shape.radius.div(look.spacing)).mul(0.5));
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
  readonly radius: Float;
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

export function stringShape(look: FluidLook): Shape {
  const endA = attribute('endA', 'vec4');
  const endB = attribute('endB', 'vec4');
  // Thinner than this, a thread would break into dots, here or in the thickness, which has half the size.
  const pixel = length(look.eye.sub(endA.xyz)).mul(look.tangent.y).mul(2).div(look.size.y);
  const thick = max(endA.w, pixel.mul(endA.w.sign()));
  const [a, b, r] = [flat(endA.xyz), flat(endB.xyz), flat(thick)];
  return {
    radius: r, fluid: endB.w, share: SHARE.string,
    corner(toEye, grow = float(0)) {
      const span = endB.xyz.sub(endA.xyz).toVar();
      const seen = span.sub(toEye.mul(dot(span, toEye))).toVar();
      const size = length(seen).toVar();
      const right = select(size.greaterThan(1e-5), seen.div(max(size, 1e-6)), normalize(cross(toEye, vec3(0.31, 0.2, 0.93))));
      const up = cross(toEye, right);
      const at = positionGeometry.xy;
      const round = thick.mul(1.03).add(grow);
      return mix(endA.xyz, endB.xyz, 0.5).add(right.mul(at.x.mul(size.mul(0.5).add(round)))).add(up.mul(at.y.mul(round)));
    },
    hit(from, ray) {
      const ba = b.sub(a);
      const oa = from.sub(a).toVar();
      const [baba, bard, baoa] = [max(dot(ba, ba), 1e-10).toVar(), dot(ba, ray).toVar(), dot(ba, oa).toVar()];
      const side = roots(
        max(baba.sub(bard.mul(bard)), 1e-12), baba.mul(dot(ray, oa)).sub(baoa.mul(bard)),
        baba.mul(dot(oa, oa)).sub(baoa.mul(baoa)).sub(r.mul(r).mul(baba)),
      ).toVar();
      const ball = (at: Float) => {
        const o = select(at.lessThan(0), oa, from.sub(b));
        return roots(float(1), dot(ray, o), dot(o, o).sub(r.mul(r)));
      };
      const [near, far] = [baoa.add(side.x.mul(bard)).toVar(), baoa.add(side.y.mul(bard)).toVar()];
      const within = (at: Float) => at.greaterThan(0).and(at.lessThan(baba));
      const missed = side.x.greaterThan(side.y);
      return select(missed, side, vec2(select(within(near), side.x, ball(near).x), select(within(far), side.y, ball(far).y)));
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
    return { hit, z: cameraViewMatrix.mul(vec4(positionWorld.add(ray.mul(hit.x)), 1)).z };
  };
  material.depthNode = viewZToPerspectiveDepth(away().z, cameraNear, cameraFar);
  const tag = flat(tagOf(shape, look));
  material.fragmentNode = Fn(() => {
    const { hit, z } = away();
    Discard(hit.x.greaterThan(hit.y));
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
    const { hit } = cast(shape);
    const z = cameraViewMatrix.mul(vec4(positionWorld, 1)).z.negate();
    const front = texture(raw).load(ivec2(screenUV.mul(look.size))).rg.toVar();
    // Without fluid, the picture of the depth holds the object. A thin thread may lie between two of its pixels.
    Discard(hit.x.greaterThan(hit.y).or(front.y.lessThan(0.5).and(z.sub(look.spacing).greaterThan(front.x))));
    const first = fluidOf(max(front.y, 1)).toVar();
    const behind = z.sub(front.x).toVar();
    const covered = max(smoothstep(...ANOTHER, behind), first.equal(flat(index)).select(0, smoothstep(...UNDER, behind.div(look.spacing))));
    const hidden = front.y.lessThan(0.5).select(0, covered.mul(hidesOf(look, first)));
    return which.mul(hit.y.sub(hit.x).mul(shape.share)).mul(hidden.oneMinus());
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
  material.fragmentNode = vec4(z, shape.radius.mul(64), 1, 1).mul(1 / 16);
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
