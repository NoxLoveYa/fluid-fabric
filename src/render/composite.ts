// Puts the three layers of a frame together: object, fabric and fluid, sorted at every pixel.

import { HalfFloatType, NodeMaterial, QuadMesh, RenderTarget, type Euler, type Material, type Node, type Texture, type WebGPURenderer } from 'three/webgpu';
import { exp, float, Fn, fwidth, If, ivec2, max, min, mix, normalize, screenCoordinate, screenUV, smoothstep, texture, vec2, vec3, vec4 } from 'three/tsl';
import type { FluidLayer } from './fluid';
import { hidesOf, shadeOf } from './fluid/look';
import { shadeFluid } from './fluid/shading';
import { distanceAt, fluidOf, within } from './fluid/shapes';
import type { Openness } from './scene/object';
import { drawFluid } from './toon/fluid';
import { around as ringOf, objectLines } from './toon/lines';
import { toned, type ToonLook } from './toon/look';

/** Where to read the way of the light: the middle and two rings. */
const WAY_TAPS: readonly (readonly [number, number])[] = [[0, 0], ...[0, 1, 2, 3, 4, 5, 6, 7].map((k): [number, number] => {
  const [away, angle] = [k % 2 ? 1.3 : 0.65, (k * Math.PI) / 4 + 0.3];
  return [Math.cos(angle) * away, Math.sin(angle) * away];
})];

/** Where to read which fluid lies in front: a spiral, dense enough that the border between two fluids has no steps. */
const FRONT_TAPS: readonly (readonly [x: number, y: number, weight: number])[] = Array.from({ length: 14 }, (_, k) => {
  const [away, angle] = [Math.sqrt((k + 0.3) / 14) * 1.7, k * 2.39996];
  return [Math.cos(angle) * away, Math.sin(angle) * away, Math.exp(-away * away)];
});

const FRONT_WEIGHT = FRONT_TAPS.reduce((sum, tap) => sum + tap[2], 0);

/** Surfaces this far apart hardly share their colour. */
const SAME_STRAND = 0.035;

/** Fluid sinks into a thread over this distance, as a share of the particle spacing, so that no hard line shows. */
const SINK = 0.35;

export interface CompositeInput {
  /** Object and backdrop, with depth. */
  readonly base: RenderTarget;
  /** Fabric alone, premultiplied, with the depth of fabric and object. */
  readonly cloth: RenderTarget;
  readonly fluid: FluidLayer;
  readonly environment: Texture;
  readonly environmentRotation: Euler;
  readonly openness: Openness;
  readonly toon: ToonLook;
}

export interface Composite {
  /** The whole scene in linear light, before tone mapping. Its alpha is 1. */
  readonly target: RenderTarget;
  render(renderer: WebGPURenderer, drawn: boolean): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

export function createComposite(input: CompositeInput): Composite {
  const target = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  target.texture.generateMipmaps = false;
  target.texture.name = 'composite';
  const build = (node: Node<'vec4'>) => {
    const material = new NodeMaterial();
    material.depthTest = material.depthWrite = false;
    material.fragmentNode = node;
    // Three.js turns every environment by this, and a full-screen pass has no scene to take it from.
    Object.assign(material, { envMapRotation: input.environmentRotation });
    return new QuadMesh(material);
  };
  const quads = {
    wet: build(withFluid(input, false)), dry: build(withoutFluid(input)),
    drawnWet: build(withFluid(input, true)), drawnDry: build(drawnWithoutFluid(input)),
  };
  return {
    target,
    render(renderer, drawn) {
      renderer.setRenderTarget(target);
      const { present } = input.fluid;
      (drawn ? (present ? quads.drawnWet : quads.drawnDry) : present ? quads.wet : quads.dry).render(renderer);
      renderer.setRenderTarget(null);
    },
    resize: (width, height) => target.setSize(width, height),
    dispose() {
      target.dispose();
      for (const quad of Object.values(quads)) (quad.material as Material).dispose();
    },
  };
}

/**
 * Share of the light that a place on the object loses to fluid right above it. The shadow map is too coarse for a drop
 * that lies on the surface, so this looks a few steps towards the light in the picture itself. The higher the fluid, the
 * softer and lighter its shadow, so it is darkest right at the fluid.
 */
function contactShadow({ look, thickness, coarse }: FluidLayer, position: Node<'vec3'>): Node<'float'> {
  const dark = [0, 1, 2, 3].map((i) => shadeOf(look.body.element(i).w));
  const steps = [0.5, 1.1, 1.8, 2.6].map((height) => {
    const seen = look.cameraView.mul(vec4(position.add(look.toLight.mul(look.spacing.mul(height))), 1)).toVar();
    const distance = seen.z.negate();
    const at = seen.xy.div(distance).div(look.tangent).mul(vec2(0.5, -0.5)).add(0.5).toVar();
    const way = texture(thickness, at).level(look.level.add(height * 0.4 - 0.2).max(0.5)).toVar();
    const thick = way.x.mul(dark[0]!).add(way.y.mul(dark[1]!)).add(way.z.mul(dark[2]!)).add(way.w.mul(dark[3]!));
    const above = texture(coarse, at).level(look.level).toVar();
    const near = smoothstep(9, 4, above.x.div(max(above.w, 1e-6)).sub(distance).abs().div(look.spacing));
    return exp(thick.div(look.spacing).mul(-2.4)).oneMinus().mul(near).mul(1.1 - height * 0.3);
  });
  return steps.reduce((a, b) => max(a, b)).mul(0.78);
}

const over = (front: Node<'vec4'>, back: Node<'vec3'>) => front.rgb.add(back.mul(front.a.oneMinus()));

function withoutFluid({ base, cloth }: CompositeInput): Node<'vec4'> {
  return vec4(over(texture(cloth.texture, screenUV), texture(base.texture, screenUV).rgb), 1);
}

/** Object and backdrop with their lines. */
function drawnBase({ base, fluid, toon }: CompositeInput): Node<'vec3'> {
  return mix(texture(base.texture, screenUV).level(float(0)).rgb, toon.ink, objectLines(toon, base.texture, fluid.look.picture));
}

function drawnWithoutFluid(input: CompositeInput): Node<'vec4'> {
  return Fn(() => vec4(over(texture(input.cloth.texture, screenUV), drawnBase(input)), 1))();
}

/** Two strips inside the outline of the fluid that have the same width everywhere: a thin one towards the light, and one all around. */
function rims({ fluid: { surface, look }, toon }: CompositeInput, last: Node<'ivec2'>, distance: Node<'float'>, large: Node<'float'>) {
  const light = look.cameraView.mul(vec4(look.toLight, 0)).xy.mul(vec2(1, -1)).toVar();
  const toward = light.div(max(light.length(), 1e-4)).toVar();
  const strip = (width: Node<'float'>, count: number, part: (x: number, y: number) => Node<'float'>) => ringOf(count).map(([x, y]) => {
    const at = screenUV.add(vec2(x, y).mul(width).div(look.picture)).clamp(0, 1).toVar();
    const beyond = texture(surface).load(within(ivec2(at.mul(look.size)), last)).w.add(look.middle).sub(distance).div(look.spacing);
    return max(smoothstep(0.57, 0.43, texture(surface, at).level(float(0)).z), smoothstep(5, 7, beyond)).mul(part(x, y));
  }).reduce((a, b) => max(a, b)).toVar();
  return { edge: strip(toon.edge, 12, (x, y) => smoothstep(0.3, 0.55, toward.x.mul(x).add(toward.y.mul(y)))).mul(large), belt: strip(toon.belt, 14, () => float(1)).mul(large) };
}

function withFluid(input: CompositeInput, drawn: boolean): Node<'vec4'> {
  const { base, cloth, fluid, environment, openness, toon } = input;
  const { look } = fluid;
  return Fn(() => {
    const pixel = ivec2(screenCoordinate.xy);
    const fabric = texture(cloth.texture, screenUV).level(float(0)).toVar();
    const onScreen = screenUV.mul(2).sub(1).mul(vec2(1, -1)).mul(look.tangent).toVar();
    const placeAt = (distance: Node<'float'>) => look.cameraWorld.mul(vec4(onScreen.mul(distance), distance.negate(), 1)).xyz;
    const objectAt = distanceAt(base.depthTexture!, pixel, look.planes).toVar();
    const contact = float(0).toVar();
    // Three levels up, a pixel covers more than the longest shadow.
    If(texture(fluid.coarse, screenUV).level(look.level.add(3)).w.greaterThan(1e-4), () => {
      contact.assign(contactShadow(fluid, placeAt(objectAt)));
    });
    const plain = drawn ? drawnBase(input) : texture(base.texture, screenUV).level(float(0)).rgb;
    // In a drawing, fluid throws a small hard shadow on what it lies on.
    const behind = (drawn
      ? mix(plain, toned(toon, plain, float(0.75)), smoothstep(0.22, 0.4, contact))
      : plain.mul(contact.oneMinus())).toVar();
    const result = over(fabric, behind).toVar();

    // Enlarges the surface to the size of the picture. The outline is blended evenly and cut afterwards, so its edge is
    // as sharp as the picture. Normal and distance come only from texels that lie on the same surface as the nearest one.
    const place = screenUV.mul(look.size).sub(0.5);
    const corner = place.floor();
    const part = place.sub(corner).toVar();
    const last = ivec2(look.size).sub(1);
    const taps = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => ({
      value: texture(fluid.surface).load(within(ivec2(corner).add(ivec2(x!, y!)), last)).toVar(),
      share: (x ? part.x : part.x.oneMinus()).mul(y ? part.y : part.y.oneMinus()).toVar(),
    }));
    const outline = taps.reduce<Node<'float'>>((sum, { value, share }) => sum.add(value.z.mul(share)), float(0)).toVar();
    const softness = max(fwidth(outline).mul(0.75), 0.015).toVar();
    const inkInside = float(0).toVar();
    // A line and a bright edge would leave nothing of a small drop but a ring.
    const large = float(1).toVar();
    if (drawn) {
      const near = texture(fluid.coarse, screenUV).level(look.level.add(2)).toVar();
      // A pool close by must not lend its line to a drop. At the edge of a body, half of a ring just wider than a drop is
      // fluid, and beside a pool less than a third.
      const wide = vec2(near.y.mul(2.6)).div(look.tangent.mul(2).mul(max(near.x, 1e-6))).toVar();
      const full = ringOf(12).map(([x, y]) => smoothstep(0.4, 0.6, texture(fluid.surface, screenUV.add(vec2(x, y).mul(wide)).clamp(0, 1)).level(float(0)).z)).reduce((a, b) => a.add(b));
      large.assign(smoothstep(0.34, 0.48, near.w).mul(smoothstep(3.2, 5, full)));
    }

    if (drawn) {
      // A line where fluid ends within its width: the fluid may end in front of the scene or in front of other fluid.
      If(texture(fluid.coarse, screenUV).level(look.level.add(2)).w.greaterThan(1e-4).and(toon.line.greaterThan(0.05)), () => {
        const own = outline.greaterThan(0.5).select(texture(fluid.surface).load(within(ivec2(screenUV.mul(look.size)), last)).w.add(look.middle), 1e3).toVar();
        const solid = min(objectAt, own.add(look.spacing)).toVar();
        const clothHere = distanceAt(cloth.depthTexture!, pixel, look.planes).toVar();
        const line = float(0).toVar();
        const overlap = float(0).toVar();
        for (const [x, y] of ringOf(14)) {
          const at = screenUV.add(vec2(x, y).mul(toon.line).mul(1.5).div(look.picture)).clamp(0, 1).toVar();
          const away = texture(fluid.surface).load(within(ivec2(at.mul(look.size)), last)).w.add(look.middle).toVar();
          const edge = texture(fluid.surface, at).level(float(0)).z;
          const free = smoothstep(-0.8, -0.4, solid.sub(away).div(look.spacing));
          const inner = smoothstep(5, 7, own.sub(away).abs().div(look.spacing));
          const above = smoothstep(-1, 0, clothHere.sub(away).div(look.spacing));
          const ends = smoothstep(0.43, 0.57, edge).mul(free).mul(above);
          line.assign(max(line, ends));
          overlap.addAssign(smoothstep(0.43, 0.57, edge).mul(above).mul(inner).div(14));
        }
        // Where fluid passes in front of other fluid, the share of the ring makes a smooth line out of whole texels.
        line.assign(outline.greaterThan(0.5).select(smoothstep(0.1, 0.32, overlap), line).mul(large));
        result.assign(mix(result, toon.ink, line));
        behind.assign(mix(behind, toon.ink, line.mul(outline.greaterThan(0.5).select(0, 1))));
        inkInside.assign(line);
      });
    }

    If(outline.greaterThan(0.3), () => {
      const nearest = texture(fluid.surface).load(within(ivec2(screenUV.mul(look.size)), last)).toVar();
      const weights = taps.map(({ value, share }) =>
        share.mul(value.z.greaterThan(0.05).select(1, 0)).mul(exp(value.w.sub(nearest.w).abs().mul(-1.2).div(look.spacing))).add(value.z.mul(1e-5)));
      const all = max(weights.reduce((a, b) => a.add(b)), 1e-6);
      const surface = taps.reduce<Node<'vec4'>>((sum, { value }, i) => sum.add(value.mul(weights[i]!)), vec4(0)).div(all).toVar();
      const distance = surface.w.add(look.middle).toVar();

      const shown = smoothstep(softness.negate(), softness, outline.sub(0.5))
        .mul(smoothstep(-1.1, -0.7, objectAt.sub(distance).div(look.spacing))).toVar();

      If(shown.greaterThan(0.002), () => {
        const position = placeAt(distance).toVar();
        const ray = normalize(position.sub(look.eye)).toVar();
        const tilt = surface.xy.toVar();
        const change = (a: number, b: number) => taps[a]!.value.xy.sub(taps[b]!.value.xy).length();
        const bend = max(change(0, 1), change(0, 2));
        const normal = normalize(look.cameraWorld.mul(vec4(tilt, max(tilt.dot(tilt).oneMinus(), 1e-4).sqrt(), 0)).xyz).toVar();

        // The way of the light, smoothed as much as the surface, but only over places on the same strand. Near the
        // outline it is divided by the share that is fluid.
        const reachOut = vec2(look.level.mul(0.5).exp2().mul(drawn ? 1.5 : 2.4)).div(look.size.mul(0.5)).toVar();
        const around = vec4(0).toVar();
        const counted = float(1e-4).toVar();
        const calm = vec2(0).toVar();
        const alikes = float(0).toVar();
        for (const [x, y] of WAY_TAPS) {
          const at = screenUV.add(reachOut.mul(vec2(x, y))).toVar();
          const there = texture(fluid.surface).load(within(ivec2(at.mul(look.size)), last)).toVar();
          const step = there.w.sub(surface.w).div(min(look.spacing.mul(2.5), SAME_STRAND)).toVar();
          const alike = exp(step.mul(step).negate()).mul(there.z.greaterThan(0.05).select(1, 0)).add(1e-3).toVar();
          around.addAssign(texture(fluid.thickness, at).level(look.level.mul(drawn ? 0.15 : 0.25)).mul(alike));
          counted.addAssign(alike);
          // Large shapes need a surface without the small bumps.
          if (drawn) calm.addAssign(there.xy.mul(alike));
        }
        // Around a small drop in front of other fluid hardly any place is on the same strand, so only its own middle counts.
        around.assign(mix(texture(fluid.thickness, screenUV).level(float(0)), around.div(counted), smoothstep(0.2, 0.45, counted.div(WAY_TAPS.length))));
        if (drawn) {
          for (const [x, y] of WAY_TAPS) {
            const there = texture(fluid.surface).load(within(ivec2(screenUV.add(reachOut.mul(2.4).mul(vec2(x, y))).mul(look.size)), last)).toVar();
            const step = there.w.sub(surface.w).div(look.spacing.mul(3)).toVar();
            const alike = exp(step.mul(step).negate()).mul(there.z.greaterThan(0.05).select(1, 0)).toVar();
            calm.addAssign(there.xy.mul(alike));
            alikes.addAssign(alike);
          }
          tilt.assign(calm.div(counted.add(alikes)));
        }
        const raw = max(around.x.add(around.y).add(around.z).add(around.w), 1e-6).toVar();
        const whole = max(raw.div(max(outline, 0.45)), look.spacing.mul(0.9)).toVar();
        // Two fluids that touch have a border between them, and hardly a mixture.
        const most = max(max(around.x, around.y), max(around.z, around.w)).max(1e-6);
        const parted = around.mul(around.div(most).pow(vec4(3))).toVar();
        const way = parted.mul(whole.div(max(parted.dot(vec4(1)), 1e-6))).toVar();
        // Where a drop lies in front of a body, the thickness holds both. There the fluid in front, on the same strand, has
        // the colour, as far as it is opaque. Something far behind the surface close by tells that it is a drop.
        If(raw.sub(most).greaterThan(raw.mul(0.02)), () => {
          const front = vec4(0).toVar();
          const seen = float(1e-4).toVar();
          const beyond = float(0).toVar();
          for (const [x, y, weight] of FRONT_TAPS) {
            const there = texture(fluid.raw).load(within(ivec2(screenUV.add(reachOut.mul(vec2(x, y))).mul(look.size)), last)).toVar();
            const step = there.x.sub(distance).div(min(look.spacing.mul(2.5), SAME_STRAND)).toVar();
            beyond.addAssign(there.y.greaterThan(0.5).and(step.greaterThan(1)).select(weight / FRONT_WEIGHT, 0));
            const alike = exp(step.mul(step).negate()).mul(there.y.greaterThan(0.5).select(weight, 0)).toVar();
            const index = fluidOf(max(there.y, 1)).toVar();
            front.addAssign(vec4(index.equal(0).select(1, 0), index.equal(1).select(1, 0), index.equal(2).select(1, 0), index.equal(3).select(1, 0)).mul(alike).mul(hidesOf(look, index)));
            seen.addAssign(alike);
          }
          front.mulAssign(smoothstep(0.04, 0.2, beyond).div(seen));
          way.assign(way.mul(front.dot(vec4(1)).oneMinus()).add(front.mul(whole)));
        });

        const { light, passes } = drawn
          ? drawFluid(look, toon, {
            normal: vec3(tilt, max(tilt.dot(tilt).oneMinus(), 1e-4).sqrt()), way, bend, lit: smoothstep(0.24, 0.3, openness.toward(position, normal, look.toLight)),
            ...rims(input, last, distance, large),
          })
          : shadeFluid(look, environment, openness, { position, normal, ray, way, bend });

        // What is behind, seen through a curved surface. Things in front of the fluid must not be pulled into it.
        // In a drawing the threads bend, but stay whole.
        const full = min(whole.mul(1.1).add(look.spacing.mul(0.6)), 0.16);
        const reach = drawn ? full.mul(0.4) : full;
        const bent = screenUV.sub(tilt.mul(vec2(1, -1)).mul(reach).div(look.tangent.mul(2).mul(distance))).clamp(0.001, 0.999).toVar();
        const margin = look.spacing.mul(2);
        const from = distanceAt(base.depthTexture!, ivec2(bent.mul(look.picture)), look.planes).greaterThan(distance.sub(margin)).select(bent, screenUV).toVar();
        const seenBase = texture(base.texture, from).level(float(0)).rgb.toVar();
        const clothAt = (at: Node<'vec2'>) => distanceAt(cloth.depthTexture!, ivec2(at.mul(look.picture)), look.planes);
        const seenCloth = texture(cloth.texture, from).level(float(0)).mul(clothAt(from).greaterThan(distance.sub(margin)).select(1, 0));

        // The threads next to this pixel count as well, because their soft edges reach farther than their depth.
        const thread = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
          .map(([x, y]) => distanceAt(cloth.depthTexture!, within(pixel.add(ivec2(x!, y!)), ivec2(look.picture).sub(1)), look.planes))
          .reduce((a, b) => min(a, b));
        const inFront = smoothstep(look.spacing.mul(-SINK), look.spacing.mul(SINK), thread.sub(distance)).toVar();

        const under = mix(behind, light.add(passes.mul(seenBase)), shown);
        const above = mix(result, light.add(passes.mul(over(seenCloth, seenBase))), shown);
        const sorted = mix(over(fabric, under), above, inFront);
        result.assign(drawn ? mix(sorted, toon.ink, inkInside.mul(outline.greaterThan(0.5).select(1, 0))) : sorted);
      });
    });
    return vec4(result, 1);
  })();
}
