// The passes of the fluid: raw depth, way of the light through it, smooth depth and outline, then the surface.
//
// | Pass      | Size             | Content                                                                    |
// |-----------|------------------|----------------------------------------------------------------------------|
// | coarse    | a quarter        | sums of distance and radius, as weights for the next one                   |
// | scale     | a quarter + mips | mean distance, radius and thickness of the body, which set the blur        |
// | broad     | a quarter + mips | where a body is wider than a few particles, which allows a wide blur       |
// | depth     | full             | distance of the nearest surface, its fluid and radius, 0 for the object    |
// | thickness | half             | way of the light through each of the four fluids                           |
// | smooth    | half, 7 times    | distance and outline without bumps, and without threads and specks         |
// | bodies    | half             | normal, outline and distance of what the blur has left                     |
// | surface   | full             | the same with threads and specks                                           |
//
// "Full" is the size of the picture times `fluidScale`.

import {
  FloatType, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, NearestFilter, NodeMaterial, PlaneGeometry, QuadMesh, RenderTarget, RGBAFormat,
  RGFormat, Scene, type Color, type DepthTexture, type Material, type Node, type PerspectiveCamera, type Texture, type WebGPURenderer,
} from 'three/webgpu';
import { float, ivec2, max, screenUV, texture, vec4 } from 'three/tsl';
import { TIER_SPECS } from '../../contracts/quality';
import type { Settings } from '../../contracts/settings';
import type { InstancedOutputs, SimOutputs } from '../../contracts/simulation';
import { bodiesOf, broadness, halved, smoothing, surfaceOf } from './filter';
import { createFluidLook, setFluidLook, type FluidLook } from './look';
import {
  coarseMaterial, depthMaterial, distanceAt, objectMaterial, particleQuads, particleShape, shadowMaterial, stringQuads, stringShape, thicknessMaterial, type InstancedMesh,
} from './shapes';

export interface FluidLayer {
  readonly look: FluidLook;
  /** Normal x and y in the space of the camera, outline (the fluid is where it is above 0.5), distance minus `look.middle`. */
  readonly surface: Texture;
  /** Distance of the nearest particle or string, and its tag. See `tagOf` in shapes.ts. */
  readonly raw: Texture;
  /** Way of the light through ink, water, glue and jelly. Half the size of `surface`, with mipmaps. */
  readonly thickness: Texture;
  /** Sums of distance, radius, thickness of the body and weight, blurred. See `surroundings` in filter.ts. */
  readonly coarse: Texture;
  /** What throws the shadow. Only the shadow camera may see it. */
  readonly shadow: readonly InstancedMesh[];
  /** False while there is no fluid, and then the textures are out of date. */
  readonly present: boolean;
  bind(outputs: SimOutputs): void;
  set(settings: Readonly<Settings>, toLight: readonly [number, number, number], keyColor: Color): void;
  /** Size of the fluid passes and of the whole picture, in pixels. */
  resize(size: readonly [number, number], picture: readonly [number, number]): void;
  /** Once a frame, also without fluid: the last particles have to take their shadow with them. */
  update(): void;
  /** `setFluidCamera` comes first. */
  render(renderer: WebGPURenderer, camera: PerspectiveCamera): void;
  /** Lets go of the buffers of the simulation. */
  release(): void;
  dispose(): void;
}

const target = (format: typeof RGBAFormat | typeof RGFormat, type: typeof FloatType | typeof HalfFloatType, depthBuffer = false) => {
  const result = new RenderTarget(1, 1, { format, type, depthBuffer, minFilter: NearestFilter, magFilter: NearestFilter });
  result.texture.generateMipmaps = false;
  return result;
};
const smooth = (result: RenderTarget, mipmaps: boolean) => {
  result.texture.magFilter = LinearFilter;
  result.texture.minFilter = mipmaps ? LinearMipmapLinearFilter : LinearFilter;
  result.texture.generateMipmaps = mipmaps;
  return result;
};

/** `sceneDepth` is the depth of the object and the backdrop, at the size of the picture. */
export function createFluidLayer(sceneDepth: DepthTexture): FluidLayer {
  const look = createFluidLook();
  const targets = {
    coarse: target(RGBAFormat, HalfFloatType),
    thickness: smooth(target(RGBAFormat, HalfFloatType), true),
    scale: smooth(target(RGBAFormat, HalfFloatType), true),
    broad: smooth(target(RGBAFormat, HalfFloatType), true),
    raw: target(RGFormat, FloatType, true),
    ping: target(RGFormat, FloatType),
    pong: target(RGFormat, FloatType),
    bodies: target(RGBAFormat, HalfFloatType),
    surface: target(RGBAFormat, HalfFloatType),
  };
  // Only the lines of the drawn style read this between its texels.
  targets.surface.texture.magFilter = targets.surface.texture.minFilter = LinearFilter;
  for (const [name, each] of Object.entries(targets)) each.texture.name = `fluid ${name}`;
  const scenes = { coarse: new Scene(), thickness: new Scene(), depth: new Scene() };

  const pass = (node: Node<'vec4'>, to: RenderTarget) => {
    const material = new NodeMaterial();
    material.depthTest = material.depthWrite = false;
    material.fragmentNode = node;
    return { quad: new QuadMesh(material), to };
  };
  const sums = texture(targets.coarse.texture, screenUV).toVar();
  const thick = texture(targets.thickness.texture, screenUV).level(float(1));
  const body = thick.x.add(thick.y).add(thick.z).add(thick.w).toVar();
  const scale = pass(vec4(sums.x.div(max(sums.z, 1e-6)), sums.y.div(max(sums.z, 1e-6)).div(64), body, 1).mul(sums.z.sign()), targets.scale);
  const { raw, ping, pong } = targets;
  const maps = { coarse: targets.scale.texture, broad: targets.broad.texture };
  const smoothed = [
    pass(broadness(maps.coarse, look), targets.broad),
    pass(halved(raw.texture, look), pong),
    pass(smoothing(pong.texture, maps, look, [1, 0], 0), ping), pass(smoothing(ping.texture, maps, look, [0, 1], 0), pong),
    pass(smoothing(pong.texture, maps, look, [1, 0], 1), ping), pass(smoothing(ping.texture, maps, look, [0, 1], 1), pong),
    pass(smoothing(pong.texture, maps, look, [1, 0], 2), ping), pass(smoothing(ping.texture, maps, look, [0, 1], 2), pong),
    pass(bodiesOf(pong.texture, maps, look), targets.bodies), pass(surfaceOf(targets.bodies.texture, raw.texture, maps.coarse, look), targets.surface),
  ];

  const place = () => distanceAt(sceneDepth, ivec2(screenUV.mul(look.picture)), look.planes);
  const behind = new Mesh(new PlaneGeometry(2, 2), objectMaterial(place, look));
  behind.frustumCulled = false;
  behind.renderOrder = -1;
  const shapes = { particle: particleShape(), string: stringShape(look) };
  const materials = Object.values(shapes).map((shape) => ({
    coarse: coarseMaterial(shape, look), thickness: thicknessMaterial(shape, raw.texture, look), depth: depthMaterial(shape, look), shadow: shadowMaterial(shape, look),
  }));
  let drawn: readonly { readonly outputs: InstancedOutputs; readonly meshes: readonly InstancedMesh[] }[] = [];
  const shadow: InstancedMesh[] = [];

  function release(): void {
    // Three.js keeps the uniform buffers of a mesh until it hears this.
    for (const { meshes } of drawn) for (const mesh of meshes) mesh.dispatchEvent({ type: 'dispose' } as never);
    for (const { geometry } of drawn.map(({ meshes }) => meshes[0]!)) {
      // Disposing a geometry destroys the GPU buffers of its attributes, and most of these belong to the simulation.
      geometry.setIndex(null);
      for (const name of Object.keys(geometry.attributes)) geometry.deleteAttribute(name);
      geometry.dispose();
    }
    for (const scene of Object.values(scenes)) scene.clear();
    for (const mesh of shadow) mesh.removeFromParent();
    shadow.length = 0;
    drawn = [];
  }

  function draw(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, to: RenderTarget): void {
    renderer.setRenderTarget(to);
    renderer.render(scene, camera);
  }

  return {
    look, release, shadow, coarse: maps.coarse,
    raw: raw.texture,
    surface: targets.surface.texture,
    thickness: targets.thickness.texture,
    // The count of the simulation lags behind when it draws indirectly, so only a scene without a buffer is surely empty.
    get present() {
      return drawn.some(({ outputs }) => outputs.drawArgs !== null || outputs.count > 0);
    },

    bind(outputs) {
      release();
      look.spacing.value = TIER_SPECS[outputs.tier].particleSpacing;
      drawn = [outputs.fluid, outputs.strings].map((part, i) => {
        const geometry = i === 0 ? particleQuads(outputs.fluid) : stringQuads(outputs.strings);
        const own = materials[i]!;
        const meshes = [own.depth, own.coarse, own.thickness, own.shadow].map((material) => new Mesh(geometry, material as Material));
        // Three.js cannot see bounds that the simulation writes.
        for (const mesh of meshes) mesh.frustumCulled = false;
        scenes.depth.add(behind, meshes[0]!);
        scenes.coarse.add(meshes[1]!);
        scenes.thickness.add(meshes[2]!);
        meshes[3]!.castShadow = true;
        shadow.push(meshes[3]!);
        return { outputs: part, meshes };
      });
    },

    set(settings, toLight, keyColor) {
      setFluidLook(look, settings);
      look.toLight.value.set(...toLight);
      look.keyColor.value.set(keyColor.r, keyColor.g, keyColor.b);
      look.softLight.value = settings['light.intensity'];
    },

    resize([width, height], picture) {
      look.size.value.set(width, height);
      look.picture.value.set(...picture);
      const part = (share: number) => [Math.max(1, Math.ceil(width * share)), Math.max(1, Math.ceil(height * share))] as const;
      targets.coarse.setSize(...part(0.25));
      targets.scale.setSize(...part(0.25));
      targets.broad.setSize(...part(0.25));
      targets.thickness.setSize(...part(0.5));
      look.small.value.set(...part(0.5));
      for (const half of [ping, pong, targets.bodies]) half.setSize(...part(0.5));
      for (const full of [raw, targets.surface]) full.setSize(width, height);
    },

    update() {
      for (const { outputs, meshes } of drawn) {
        if (!outputs.drawArgs) meshes[0]!.geometry.instanceCount = outputs.count;
        for (const mesh of meshes) mesh.visible = outputs.drawArgs !== null || outputs.count > 0;
      }
    },

    render(renderer, camera) {
      draw(renderer, scenes.coarse, camera, targets.coarse);
      draw(renderer, scenes.depth, camera, raw);
      draw(renderer, scenes.thickness, camera, targets.thickness);
      for (const { quad, to } of [scale, ...smoothed]) {
        renderer.setRenderTarget(to);
        quad.render(renderer);
      }
      renderer.setRenderTarget(null);
    },

    dispose() {
      release();
      for (const { quad } of [scale, ...smoothed]) (quad.material as Material).dispose();
      behind.geometry.dispose();
      (behind.material as Material).dispose();
      for (const own of materials) for (const material of Object.values(own)) material.dispose();
      for (const each of Object.values(targets)) each.dispose();
    },
  };
}
