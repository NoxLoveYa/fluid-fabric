// What the passes of the fluid share: the camera, the size of the particles, and how each fluid answers light.

import { Color, Matrix4, PerspectiveCamera, Vector2, Vector3, Vector4, type Node } from 'three/webgpu';
import { dot, exp, float, uniform, uniformArray } from 'three/tsl';
import { FLUID_IDS, type Settings } from '../../contracts/settings';

const linear = new Color();

export function createFluidLook() {
  return {
    /** Per fluid: colour, and how strongly it scatters light, per unit of length. */
    body: uniformArray<'vec4'>(FLUID_IDS.map(() => new Vector4()), 'vec4'),
    /** Per fluid: what it takes out of light that passes, per unit of length, and roughness of the surface. */
    filter: uniformArray<'vec4'>(FLUID_IDS.map(() => new Vector4()), 'vec4'),
    /** Rest distance between two particles. */
    spacing: uniform(0.0125),
    /** Per fluid, for the drawn style: how much it hides in the middle and along the outline, gloss, and how clear it is. */
    drawn: uniformArray<'vec4'>(FLUID_IDS.map(() => new Vector4()), 'vec4'),
    /** 1 in the drawn style, whose shadows have no dither. */
    hard: uniform(0),
    toLight: uniform(new Vector3(0, 1, 0)),
    keyColor: uniform(new Vector3()),
    softLight: uniform(1),

    // The camera of the scene. A full-screen pass has a camera of its own, so the built-in nodes are wrong there.
    eye: uniform(new Vector3()),
    cameraWorld: uniform(new Matrix4()),
    cameraView: uniform(new Matrix4()),
    /** Half the width and half the height of the picture at distance 1. */
    tangent: uniform(new Vector2(1, 1)),
    /** Near and far plane. */
    planes: uniform(new Vector2(0.05, 20)),
    /** Distance from the camera to the middle of the scene. Depths are stored relative to it, which keeps them exact. */
    middle: uniform(3),
    /** Size of the fluid passes in pixels. */
    size: uniform(new Vector2(1, 1)),
    /** Size of the passes that smooth, half of `size`. */
    small: uniform(new Vector2(1, 1)),
    /** Level of the coarse map where a texel is about as large as a particle. */
    level: uniform(2),
    /** Size of the whole picture in pixels. */
    picture: uniform(new Vector2(1, 1)),
  };
}
export type FluidLook = ReturnType<typeof createFluidLook>;

type Fluids = ReturnType<typeof uniformArray<'vec4'>>;

/** Fills a list with the colour of each fluid, and how opaque it is: 0 for glass, 1 for paint. */
export function setOpacities(fluids: Fluids, settings: Readonly<Settings>): void {
  FLUID_IDS.forEach((id, i) => {
    const { r, g, b } = linear.set(settings[`fluid.${id}.color`]);
    (fluids.array![i] as Vector4).set(r, g, b, 1 - settings[`fluid.${id}.transparency`]);
  });
}

/** Stains and films do not store which fluid they are, but their colour tells how opaque they must be. */
export function opacityOf(fluids: Fluids, color: Node<'vec3'>): Node<'float'> {
  let sum: Node<'float'> = float(0);
  let weights: Node<'float'> = float(1e-6);
  for (let i = 0; i < FLUID_IDS.length; i++) {
    const fluid = fluids.element(i);
    const off = fluid.xyz.sub(color);
    const weight = exp(dot(off, off).mul(-24));
    sum = sum.add(weight.mul(fluid.w));
    weights = weights.add(weight);
  }
  return sum.div(weights).clamp(0, 1);
}

/** How dark the shadow of a fluid is that scatters this much. */
export const shadeOf = (scatter: Node<'float'>) => scatter.div(-90).exp().oneMinus().mul(0.8).add(0.2);

/** 1 for a fluid that hides nothing, such as water, and 0 from jelly on. */
export const glassOf = (look: FluidLook, body: Node<'vec4'>) => body.w.mul(look.spacing).mul(-9).exp();

/** How much a strand of this fluid hides of what is behind it. */
export const hidesOf = (look: FluidLook, fluid: Node<'int'>) => look.body.element(fluid).w.mul(look.spacing).mul(-2).exp().oneMinus();

export function setFluidLook(look: FluidLook, settings: Readonly<Settings>): void {
  look.hard.value = settings['style.mode'] === 'toon' ? 1 : 0;
  FLUID_IDS.forEach((id, i) => {
    const clear = settings[`fluid.${id}.transparency`];
    const { r, g, b } = linear.set(settings[`fluid.${id}.color`]);
    // Ink hides everything within one particle, jelly within a few, and glass never does.
    (look.body.array![i] as Vector4).set(r, g, b, 2300 * (1 - clear) ** 5.5);
    // Nearly clear fluid keeps only a hint of its colour.
    const tint = 34 * (0.12 + 0.88 * Math.min(1, 2.6 * (1 - clear)));
    const core = 1 - 0.72 * Math.max(0, (clear - 0.55) / 0.45) ** 1.5;
    const part = Math.min(1, Math.max(0, (clear - 0.4) / 0.15));
    (look.drawn.array![i] as Vector4).set(core, core + (0.72 - 0.12 * Math.max(0, (clear - 0.6) / 0.4) - core) * part * part * (3 - 2 * part), settings[`fluid.${id}.gloss`], Math.max(0, (clear - 0.6) / 0.4));
    const taken = (share: number) => -Math.log(Math.max(share, 0.004)) * tint;
    (look.filter.array![i] as Vector4).set(taken(r), taken(g), taken(b), 0.03 + 0.5 * (1 - settings[`fluid.${id}.gloss`]) ** 1.3);
  });
}

export function setFluidCamera(look: FluidLook, camera: PerspectiveCamera): void {
  camera.updateMatrixWorld();
  look.eye.value.setFromMatrixPosition(camera.matrixWorld);
  look.cameraWorld.value.copy(camera.matrixWorld);
  look.cameraView.value.copy(camera.matrixWorldInverse);
  const up = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
  look.tangent.value.set(up * camera.aspect, up);
  look.planes.value.set(camera.near, camera.far);
  look.middle.value = look.eye.value.length();
  const pixels = (look.spacing.value * look.size.value.y) / (2 * up * look.middle.value);
  look.level.value = Math.min(5, Math.max(0, Math.log2(pixels / 4) + 0.6));
}
