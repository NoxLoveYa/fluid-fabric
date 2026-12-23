// Fluid as a drawing: one flat colour, one darker band along the lower edge, hard white shapes and a thin bright edge.

import type { Node } from 'three/webgpu';
import { dot, float, max, mix, normalize, smoothstep, vec3, vec4 } from 'three/tsl';
import type { FluidLook } from '../fluid/look';
import type { FluidShade } from '../fluid/shading';
import { glint, lifted, toned, type ToonLook } from './look';

type Float = Node<'float'>;
export interface DrawnFluidPoint {
  /** In the space of the camera. */
  readonly normal: Node<'vec3'>;
  /** Way of the light through each of the four fluids. */
  readonly way: Node<'vec4'>;
  /** How much the normal changes from one pixel to the next. */
  readonly bend: Float;
  /** 1 in the light, 0 in the shadow of the object. */
  readonly lit: Float;
  /** 1 on the thin edge towards the light, and along the whole outline. */
  readonly edge: Float;
  readonly belt: Float;
}

export function drawFluid(look: FluidLook, toon: ToonLook, { normal, way, bend, lit, edge: bright, belt }: DrawnFluidPoint): FluidShade {
  // Two fluids that touch have a border between them, and no mixture.
  const strong = way.div(max(max(way.x, way.y), max(max(way.z, way.w), 1e-6))).pow(vec4(10)).add(1e-6).toVar();
  const share = strong.div(dot(strong, vec4(1))).toVar();
  const pick = (of: (index: number) => Node<'vec4'>) => (['x', 'y', 'z', 'w'] as const)
    .map((k, i) => of(i).mul(share[k] as Float)).reduce((a, b) => a.add(b)).toVar();
  const color = pick((i) => look.body.element(i)).xyz.toVar();
  const { x: core, y: outer, z: gloss, w: clear } = pick((i) => look.drawn.element(i));

  // A border as wide as a pixel: the value changes with the angle between the two directions.
  const cut = (value: Float, at: number) => {
    const soft = bend.mul(0.8 * Math.sqrt(1 - at * at)).clamp(0.004, 0.12);
    return smoothstep(soft.negate(), soft, value.sub(at));
  };
  const light = look.cameraView.mul(vec4(look.toLight, 0)).xyz.toVar();
  // The light always comes from above, so that the dark band lies along the lower edge on every side of the object.
  const above = normalize(vec3(light.x.mul(0.55), max(light.y, 0.62), 0.3)).toVar();
  const side = dot(normal, above).toVar();

  const band = cut(side, -0.12).oneMinus().toVar();
  // See-through fluid is lighter where it is thin, which is along its outline.
  const thin = belt.mul(smoothstep(0.02, 0.3, outer.sub(core).abs())).toVar();
  const strongColor = color.pow(vec3(clear.mul(1.6).add(1))).toVar();
  const body = toned(toon, strongColor, max(band, lit.oneMinus()).mul(0.95));
  const flat = mix(body, lifted(toned(toon, color, float(0)), 0.38), thin.mul(band.mul(0.6).oneMinus()));

  const toward = normalize(vec3(light.x, max(light.y, 0.3), max(light.z, 0.25)).normalize().add(vec3(0, 0, 1)));
  const near = dot(normal, toward);
  const white = cut(near, 0.955).mul(smoothstep(0.25, 0.45, gloss)).toVar();
  const hides = max(mix(mix(core, max(core, 0.24), band), outer, belt), max(white, bright.mul(0.9))).toVar();
  const shown = mix(mix(flat, lifted(color, 0.72).mul(toon.rim), bright), glint(white), white);
  return { light: shown.mul(hides).toVar(), passes: vec3(hides.oneMinus()).toVar() };
}
