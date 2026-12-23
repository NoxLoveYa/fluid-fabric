// Puts the three layers of a frame together: object, fabric and fluid, sorted at every pixel.

import { HalfFloatType, NodeMaterial, QuadMesh, RenderTarget, type Euler, type Material, type Node, type Texture, type WebGPURenderer } from 'three/webgpu';
import { exp, float, Fn, fwidth, If, ivec2, max, min, mix, normalize, screenCoordinate, screenUV, smoothstep, texture, vec2, vec4 } from 'three/tsl';
import type { FluidLayer } from './fluid';
import { shadeOf } from './fluid/look';
import { shadeFluid } from './fluid/shading';
import { distanceAt, within } from './fluid/shapes';
import type { Openness } from './scene/object';

/** Where to read the way of the light: the middle and two rings. */
const WAY_TAPS: readonly (readonly [number, number])[] = [[0, 0], ...[0, 1, 2, 3, 4, 5, 6, 7].map((k): [number, number] => {
  const [away, angle] = [k % 2 ? 1.3 : 0.65, (k * Math.PI) / 4 + 0.3];
  return [Math.cos(angle) * away, Math.sin(angle) * away];
})];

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
}

export interface Composite {
  /** The whole scene in linear light, before tone mapping. Its alpha is 1. */
  readonly target: RenderTarget;
  render(renderer: WebGPURenderer): void;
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
  const quads = { wet: build(withFluid(input)), dry: build(withoutFluid(input)) };
  return {
    target,
    render(renderer) {
      renderer.setRenderTarget(target);
      (input.fluid.present ? quads.wet : quads.dry).render(renderer);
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
 * that lies on the surface, so this looks a few steps towards the light in the picture itself.
 */
function contactShadow({ look, thickness, coarse }: FluidLayer, position: Node<'vec3'>): Node<'float'> {
  const dark = [0, 1, 2, 3].map((i) => shadeOf(look.body.element(i).w));
  const steps = [1, 2.2, 4].map((height) => {
    const seen = look.cameraView.mul(vec4(position.add(look.toLight.mul(look.spacing.mul(height))), 1)).toVar();
    const distance = seen.z.negate();
    const at = seen.xy.div(distance).div(look.tangent).mul(vec2(0.5, -0.5)).add(0.5).toVar();
    const way = texture(thickness, at).level(float(1 + height / 3)).toVar();
    const thick = way.x.mul(dark[0]!).add(way.y.mul(dark[1]!)).add(way.z.mul(dark[2]!)).add(way.w.mul(dark[3]!));
    const above = texture(coarse, at).level(look.level).toVar();
    const near = smoothstep(9, 4, above.x.div(max(above.w, 1e-6)).sub(distance).abs().div(look.spacing));
    return exp(thick.div(look.spacing).mul(-2.4)).oneMinus().mul(near).mul(1.1 - height * 0.11);
  });
  return steps.reduce((a, b) => max(a, b)).mul(0.78);
}

const over = (front: Node<'vec4'>, back: Node<'vec3'>) => front.rgb.add(back.mul(front.a.oneMinus()));

function withoutFluid({ base, cloth }: CompositeInput): Node<'vec4'> {
  return vec4(over(texture(cloth.texture, screenUV), texture(base.texture, screenUV).rgb), 1);
}

function withFluid({ base, cloth, fluid, environment, openness }: CompositeInput): Node<'vec4'> {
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
    const behind = texture(base.texture, screenUV).level(float(0)).rgb.mul(contact.oneMinus()).toVar();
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
        const reachOut = vec2(look.level.mul(0.5).exp2().mul(1.5)).div(look.size.mul(0.5)).toVar();
        const around = vec4(0).toVar();
        const counted = float(1e-4).toVar();
        for (const [x, y] of WAY_TAPS) {
          const at = screenUV.add(reachOut.mul(vec2(x, y))).toVar();
          const there = texture(fluid.surface).load(within(ivec2(at.mul(look.size)), last)).toVar();
          const step = there.w.sub(surface.w).div(min(look.spacing.mul(2.5), SAME_STRAND)).toVar();
          const alike = exp(step.mul(step).negate()).mul(there.z.greaterThan(0.05).select(1, 0)).add(1e-3).toVar();
          around.addAssign(texture(fluid.thickness, at).level(look.level.mul(0.15)).mul(alike));
          counted.addAssign(alike);
        }
        around.divAssign(counted);
        const raw = max(around.x.add(around.y).add(around.z).add(around.w), 1e-6).toVar();
        const whole = max(raw.div(max(outline, 0.45)), look.spacing.mul(0.9)).toVar();
        const way = around.mul(whole.div(raw)).toVar();

        const { light, passes } = shadeFluid(look, environment, openness, { position, normal, ray, way, bend });

        // What is behind, seen through a curved surface. Things in front of the fluid must not be pulled into it.
        const reach = min(whole.mul(1.1).add(look.spacing.mul(0.6)), 0.16);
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
        result.assign(mix(over(fabric, under), above, inFront));
      });
    });
    return vec4(result, 1);
  })();
}
