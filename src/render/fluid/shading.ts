// How one point of the fluid answers light.

import type { Node, Texture } from 'three/webgpu';
import { dot, exp, max, min, mix, normalize, pmremTexture, smoothstep, vec3 } from 'three/tsl';
import type { Openness } from '../scene/object';
import type { FluidLook } from './look';

type Float = Node<'float'>;
type Vec3 = Node<'vec3'>;
type Vec4 = Node<'vec4'>;

/** Everything is in the space of the scene. `way` is the length of the light's way through each of the four fluids. */
export interface FluidPoint {
  readonly position: Vec3;
  readonly normal: Vec3;
  /** From the camera to the point, length 1. */
  readonly ray: Vec3;
  readonly way: Vec4;
  /** How much the normal changes from one pixel to the next. */
  readonly bend: Float;
  /** Share of fluid that is as clear as water. See `glassOf`. */
  readonly glassy: Float;
  /** 0 inside the fluid and 1 on its outline. */
  readonly border: Float;
}

export interface FluidShade {
  /** Light that comes from the fluid itself, its reflections included. */
  readonly light: Vec3;
  /** Share of the light behind the fluid that gets through. */
  readonly passes: Vec3;
}

/** The least depth that the tint of clear fluid counts with. */
const FILM_DEPTH = 0.075;

export function shadeFluid(look: FluidLook, environment: Texture, openness: Openness, point: FluidPoint): FluidShade {
  const { position, normal, ray, way, bend, glassy, border } = point;
  const parts = [way.x, way.y, way.z, way.w];
  const sum = <T extends Node>(each: (part: Float, body: Vec4, filter: Vec4) => T) =>
    parts.map((part, i) => each(part, look.body.element(i), look.filter.element(i))).reduce((a, b) => (a as unknown as Float).add(b as unknown as Float) as unknown as T);

  const total = max(way.x.add(way.y).add(way.z).add(way.w), 1e-6).toVar();
  // Where the smoothing fills a corner that no particle covers, the way is 0, and the colour would be 0 / 0.
  const scattered = max(sum((part, body) => part.mul(body.w).add(part.mul(0.02))), 1e-6).toVar();
  // Where two fluids touch, the one that hides more gives the colour.
  const color = sum((part, body) => body.xyz.mul(part.mul(body.w).add(part.mul(0.02)))).div(scattered).toVar();
  // A highlight narrower than a pixel would break into dots, so a strong bend counts as roughness.
  const smooth = sum((part, _, filter) => filter.w.mul(part)).div(total);
  const roughness = smooth.pow(4).add(min(bend.mul(bend).mul(0.35), 0.04)).pow(0.25).toVar();
  const hides = exp(scattered.negate()).oneMinus().toVar();
  // A film of clear fluid is too thin to have a colour, so it counts as a drop of some depth, and still gets deeper with every bit more.
  const colored = total.mul(total).add(FILM_DEPTH ** 2).sqrt().div(total).sub(1).mul(glassy).add(1);
  const tint = exp(sum((part, _, filter) => filter.xyz.mul(part)).mul(colored).negate()).toVar();

  const facing = dot(normal, ray).negate().clamp(0, 1).toVar();
  const open = openness.diffuse(position, normal).toVar();
  const lit = smoothstep(0.02, 0.6, openness.toward(position, normal, look.toLight)).toVar();
  const soft = (direction: Vec3, rough: Float | number) => pmremTexture(environment, direction, vec3(rough as number).x).rgb.mul(look.softLight);

  // Light that scatters inside. A thick body swallows more of it, so ink gets deeper while white glue stays white.
  const luminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
  const deep = exp(total.div(-0.05)).oneMinus();
  const wrapped = max(dot(normal, look.toLight).add(0.35).div(1.35), 0);
  const inside = color.mul(luminance.max(0.02).pow(deep.mul(0.62)));
  // Dense fluid is lit by the key light more than by its surroundings, which models its round shape.
  const dense = exp(scattered.mul(-0.12)).oneMinus().mul(luminance.min(1).oneMinus().pow(3)).toVar();
  const body = inside.mul(soft(normal, 1).mul(open).mul(dense.mul(-0.5).add(1)).add(look.keyColor.mul(wrapped.pow(dense.add(1)).mul(lit).mul(dense.mul(0.35).add(1))).div(Math.PI))).toVar();
  const rim = color.mul(facing.oneMinus().pow(3)).mul(soft(normal, 0.8)).mul(open).mul(1.5);
  // Thin parts glow when the light stands behind them.
  const thin = exp(scattered.mul(-0.16));
  const behind = max(dot(ray, look.toLight), 0).pow(3).mul(0.9).add(facing.oneMinus().pow(2).mul(0.3)).add(0.12);
  const glow = color.mul(thin).mul(look.keyColor.mul(behind.mul(lit)).div(Math.PI).add(soft(ray, 0.8).mul(open).mul(0.35)));

  // Reflections: the panels of the environment, and the key light as a small bright spot.
  const mirrored = ray.reflect(normal).toVar();
  const fresnel = facing.oneMinus().pow(5).mul(glassy.mul(-0.2).add(0.9)).add(glassy.mul(0.015).add(0.045)).mul(roughness.mul(-0.6).add(1)).toVar();
  const seen = openness.toward(position, normal, mirrored).mul(0.9).add(0.1);
  const mirror = soft(mirrored, roughness).mul(seen).mul(fresnel);
  const half = normalize(look.toLight.sub(ray));
  const alpha = max(roughness, 0.22).pow(2).toVar();
  const spread = dot(normal, half).max(0).pow(2).mul(alpha.mul(alpha).sub(1)).add(1);
  const spot = alpha.mul(alpha).div(spread.mul(spread).mul(4 * Math.PI)).min(60).mul(glassy.mul(0.4).add(0.13));
  // A thick glossy liquid has a soft glow around the crisp highlight.
  const sheen = dot(normal, half).max(0).pow(22).mul(0.08);
  const highlight = look.keyColor.mul(spot.add(sheen)).mul(smoothstep(0, 0.15, dot(normal, look.toLight))).mul(lit);

  // A clear drop works as a lens: it gathers the key light on the side away from it.
  const across = (v: Vec3) => v.sub(ray.mul(dot(v, ray)));
  const gather = dot(normalize(across(normal).add(1e-5)), normalize(across(look.toLight).add(1e-5))).negate();
  const lens = smoothstep(0.35, 1, gather).mul(smoothstep(0.1, 0.45, facing.oneMinus())).mul(smoothstep(0.95, 0.6, facing.oneMinus()));
  // Clear fluid brightens what lies behind it. Light of its own would make it look like metal on dark cloth.
  const focus = lens.mul(lit).mul(glassy).mul(1.3).add(1);
  const caustic = look.keyColor.mul(tint).mul(lens.mul(lit).mul(glassy.mul(-0.11).add(0.16))).mul(hides.oneMinus());
  // Light that enters near the outline leaves to the side, which draws the edge of clear fluid.
  const edge = facing.oneMinus().pow(3).mul(0.5);
  // So a drop is dark on the side of the light, bright on the other, and ends in a thin dark line.
  const dim = smoothstep(-0.1, 0.9, gather.negate()).mul(smoothstep(0.03, 0.4, facing.oneMinus())).mul(0.6).add(smoothstep(0.4, 0.95, border).mul(0.8)).min(1).mul(glassy).toVar();

  // Inside the dark line runs a thin bright one, away from the light. It shows clear fluid in front of anything, polished metal too.
  const line = smoothstep(0.02, 0.3, border).mul(smoothstep(0.75, 0.4, border)).mul(smoothstep(-0.3, 0.6, gather)).mul(glassy).toVar();
  const bright = soft(normal, 0.6).add(look.keyColor.mul(0.12)).mul(open).mul(line).mul(0.55);

  return {
    light: body.add(glow).add(rim).mul(hides).add(mirror).add(highlight).add(caustic).add(bright).toVar(),
    // The dark parts are deep in the colour of the fluid, or water would look like quicksilver. Too deep, blue water on red turns grey.
    passes: tint.mul(focus).mul(max(tint, 0.74).pow(vec3(dim.mul(4)))).mul(dim.mul(0.3).oneMinus()).mul(hides.oneMinus()).mul(min(fresnel, 1).oneMinus()).mul(mix(1, 0.35, edge.mul(glassy.mul(-1.2).add(2)))).toVar(),
  };
}
