// The stage: backdrop, light and object from src/render/scene/, then the fabric and fluid layers.
//
// Every layer is a group of its own, in the order that ARCHITECTURE.md section 4 gives, so that the composite of part F3
// can draw each one into its own target.

import {
  ACESFilmicToneMapping, AgXToneMapping, Color, DataTexture, GPUTimer, Group, HemisphereLight, LinearFilter,
  LinearMipmapLinearFilter, NeutralToneMapping, NoToneMapping, PerspectiveCamera, RepeatWrapping, RGBAFormat, Scene,
  UnsignedByteType, type Material, type Mesh, type ToneMapping,
} from 'three/webgpu';
import type { ObjectMeshData } from '../contracts/geometry';
import { defaultSettings, FLUID_IDS, type SettingKey, type Settings } from '../contracts/settings';
import type { GpuContext, InstancedOutputs, Simulation } from '../contracts/simulation';
import type { Stage } from '../contracts/stage';
import { weaveCells, type WeaveTile } from '../contracts/weave';
import { createLook, fabricMesh, particleMesh, segmentMesh, type InstancedMesh } from './placeholder';
import { createBackdrop } from './scene/backdrop';
import { createDecal } from './scene/decal';
import { createEnvironment } from './scene/environment';
import { createKeyLight } from './scene/keyLight';
import { createObjectLayer, createOpenness } from './scene/object';
import { bakeOcclusion, type Occlusion } from './scene/occlusion';
import { RIGS } from './scene/rigs';

const TIMED_FRAMES = 60;
/** Texels on one side of a reflection cube face. Clear coat and polished metal show every one of them. */
const REFLECTION_SIZE = { webgpu: 512, webgl2: 256 } as const;
/** Share of the light on the paper that comes back up to the object. */
const BOUNCE = 0.5;
const TONE_MAPPING: Readonly<Record<Settings['post.toneMapping'], ToneMapping>> = {
  neutral: NeutralToneMapping, agx: AgXToneMapping, aces: ACESFilmicToneMapping, none: NoToneMapping,
};

export function createStage(context: GpuContext): Stage {
  const { renderer, backend } = context;
  renderer.shadowMap.enabled = true;
  const scene = new Scene();
  let settings: Readonly<Settings> = defaultSettings();

  const environment = createEnvironment(renderer, settings['light.environment'], REFLECTION_SIZE[backend]);
  scene.environment = environment.texture;
  // Seen only from below the floor or from outside the backdrop.
  const outside = new Color();
  scene.background = outside;
  const key = createKeyLight(backend);
  const bounce = new HemisphereLight('#000000');
  const backdrop = createBackdrop();
  const objectDecal = createDecal();
  const occluded = createOpenness();
  const object = createObjectLayer(objectDecal, occluded.openness);

  const layers = { object: new Group(), fabric: new Group(), fluid: new Group() };
  layers.object.add(object.mesh, backdrop.mesh);
  scene.add(key.light, key.light.target, bounce, layers.object, layers.fabric, layers.fluid);

  const camera = new PerspectiveCamera(40, 1, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);

  const look = createLook();
  let uvWorldSize: readonly [number, number] = [1, 1];
  let meshes: readonly Mesh[] = [];
  let instanced: readonly (readonly [InstancedMesh, InstancedOutputs])[] = [];
  let occlusion: { readonly of: ObjectMeshData; readonly baked: Occlusion } | null = null;

  const timer = new GPUTimer(renderer);
  const times: Promise<number | null>[] = [];

  function release(): void {
    layers.fabric.clear();
    layers.fluid.clear();
    for (const mesh of meshes) {
      // Disposing a geometry destroys the GPU buffers of its attributes, and most of these belong to the simulation.
      mesh.geometry.setIndex(null);
      for (const name of Object.keys(mesh.geometry.attributes)) mesh.geometry.deleteAttribute(name);
      mesh.geometry.dispose();
      (mesh.material as Material).dispose();
    }
    meshes = [];
    instanced = [];
  }

  function occlusionOf(mesh: ObjectMeshData): Occlusion {
    if (occlusion?.of !== mesh) {
      occlusion?.baked.dispose();
      occlusion = { of: mesh, baked: bakeOcclusion(mesh) };
    }
    return occlusion.baked;
  }

  function applyScene(): void {
    const rig = RIGS[settings['light.environment']];
    const rotation = settings['light.rotation'];
    scene.environmentIntensity = settings['light.intensity'];
    scene.environmentRotation.y = (rotation * Math.PI) / 180;
    key.set(rig, rotation, settings['light.key']);
    backdrop.set(settings, rig);
    object.set(settings);

    outside.set(settings['background.colorA']).multiplyScalar(rig.backdrop.fill[1] * settings['light.intensity']);
    const upward = Math.sin((rig.key.elevation * Math.PI) / 180) * settings['light.key'];
    const paper = new Color(settings['background.colorA']);
    bounce.groundColor.setRGB(paper.r * rig.key.color[0], paper.g * rig.key.color[1], paper.b * rig.key.color[2]);
    bounce.intensity = BOUNCE * upward;
  }

  return {
    camera,

    bind({ outputs }: Simulation, mesh: ObjectMeshData) {
      release();
      const { fabric, fluid, strings, threads, objectFilm } = outputs;
      const baked = occlusionOf(mesh);
      occluded.bind(baked);
      backdrop.bind(baked);
      object.bind(mesh, objectFilm, baked);

      instanced = [
        [particleMesh(fluid, look), fluid],
        [segmentMesh(strings, look, 'string'), strings],
        [segmentMesh(threads, look, 'thread'), threads],
      ];
      for (const [part, { drawArgs }] of instanced) if (drawArgs) part.geometry.setIndirect(drawArgs);
      const net = fabricMesh(fabric, look);
      const [particles, stringParts, threadParts] = instanced.map(([part]) => part);
      layers.fabric.add(net, threadParts!);
      layers.fluid.add(particles!, stringParts!);
      meshes = [net, ...instanced.map(([part]) => part)];
      for (const part of meshes) {
        // Three.js cannot see bounds that the simulation writes.
        part.frustumCulled = false;
        part.receiveShadow = true;
      }
      for (const part of layers.fluid.children) part.castShadow = true;
      uvWorldSize = fabric.uvWorldSize;
      look.weaveCells.value.set(...weaveCells(uvWorldSize, settings['fabric.netSize']));
    },

    setWeaveTile({ data, size }: WeaveTile) {
      const old = look.weaveTile.value;
      const next = new DataTexture(data as Uint8Array<ArrayBuffer>, size, size, RGBAFormat, UnsignedByteType);
      next.wrapS = next.wrapT = RepeatWrapping;
      next.magFilter = LinearFilter;
      next.minFilter = LinearMipmapLinearFilter;
      next.generateMipmaps = true;
      next.anisotropy = 8;
      next.needsUpdate = true;
      look.weaveTile.value = next;
      old.dispose();
    },

    // The fabric decal belongs to part F2, which can use createDecal() as it is.
    setAsset(slot, image) {
      if (slot === 'backgroundImage') backdrop.setImage(image);
      if (slot === 'objectDecal') objectDecal.setImage(image);
    },

    // The cursor ring and autofocus belong to part F4.
    setPointerHit() {},

    applySettings(next: Readonly<Settings>, changed: ReadonlySet<SettingKey>) {
      settings = { ...next };
      if (changed.has('light.environment')) environment.show(settings['light.environment']);
      applyScene();

      look.fabricColor.value.set(settings['fabric.color']);
      look.threadThickness.value = settings['fabric.threadThickness'];
      FLUID_IDS.forEach((id, i) => (look.fluidColors.array![i] as Color).set(settings[`fluid.${id}.color`]));
      look.weaveCells.value.set(...weaveCells(uvWorldSize, settings['fabric.netSize']));

      // Part F4 moves these two into its own pipeline.
      renderer.toneMapping = TONE_MAPPING[settings['post.toneMapping']];
      renderer.toneMappingExposure = 2 ** settings['post.exposure'];
    },

    // The fluid has no passes of its own yet, so there is nothing for fluidScale to act on.
    setResolution(width, height, pixelRatio) {
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    },

    render() {
      for (const [mesh, { count, drawArgs }] of instanced) if (!drawArgs) mesh.geometry.instanceCount = count;
      timer.begin();
      renderer.render(scene, camera);
      times.push(timer.end().then((result) => result?.delta ?? null));
      if (times.length > TIMED_FRAMES) times.shift();
    },

    async measure() {
      const known = (await Promise.all(times)).filter((time) => time !== null);
      return known.length === 0 ? null : known.reduce((sum, time) => sum + time, 0) / known.length;
    },

    // The renderer belongs to the context, so whoever made that ends it.
    dispose() {
      release();
      occlusion?.baked.dispose();
      occluded.dispose();
      object.dispose();
      objectDecal.dispose();
      backdrop.dispose();
      key.light.dispose();
      environment.dispose();
      look.weaveTile.value.dispose();
    },
  };
}
