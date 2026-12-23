// A plain placeholder stage: lit object, shaded fabric, simple shapes for particles. Parts F1 to F4 replace it.

import {
  Color, DataTexture, DirectionalLight, GPUTimer, HemisphereLight, LinearFilter, LinearMipmapLinearFilter,
  PerspectiveCamera, RepeatWrapping, RGBAFormat, Scene, UnsignedByteType, type Material, type Mesh,
} from 'three/webgpu';
import type { ObjectMeshData } from '../contracts/geometry';
import { FLUID_IDS, type SettingKey, type Settings } from '../contracts/settings';
import type { GpuContext, InstancedOutputs, Simulation } from '../contracts/simulation';
import type { Stage } from '../contracts/stage';
import { weaveCells, type WeaveTile } from '../contracts/weave';
import { createLook, fabricMesh, objectMesh, particleMesh, segmentMesh, type InstancedMesh } from './placeholder';

const TIMED_FRAMES = 60;

export function createStage(context: GpuContext): Stage {
  const { renderer } = context;
  const scene = new Scene();
  const background = new Color();
  scene.background = background;
  const key = new DirectionalLight('#fff6ea', 2.4);
  key.position.set(1.5, 2.5, 3);
  const rim = new DirectionalLight('#cdd8ff', 1.2);
  rim.position.set(-2.5, 1, -1.5);
  scene.add(new HemisphereLight('#ffffff', '#a89aa0', 1.5), key, rim);

  const camera = new PerspectiveCamera(40, 1, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);

  const look = createLook();
  let netSize = 1;
  let uvWorldSize: readonly [number, number] = [1, 1];
  let meshes: readonly Mesh[] = [];
  let instanced: readonly (readonly [InstancedMesh, InstancedOutputs])[] = [];

  const timer = new GPUTimer(renderer);
  const times: Promise<number | null>[] = [];

  function release(): void {
    for (const mesh of meshes) {
      scene.remove(mesh);
      // Disposing a geometry destroys the GPU buffers of its attributes, and most of these belong to the simulation.
      mesh.geometry.setIndex(null);
      for (const name of Object.keys(mesh.geometry.attributes)) mesh.geometry.deleteAttribute(name);
      mesh.geometry.dispose();
      (mesh.material as Material).dispose();
    }
    meshes = [];
    instanced = [];
  }

  return {
    camera,

    bind({ outputs }: Simulation, object: ObjectMeshData) {
      release();
      const { fabric, fluid, strings, threads, objectFilm } = outputs;
      instanced = [
        [particleMesh(fluid, look), fluid],
        [segmentMesh(strings, look, 'string'), strings],
        [segmentMesh(threads, look, 'thread'), threads],
      ];
      for (const [mesh, { drawArgs }] of instanced) if (drawArgs) mesh.geometry.setIndirect(drawArgs);
      meshes = [objectMesh(object, objectFilm, look), fabricMesh(fabric, look), ...instanced.map(([mesh]) => mesh)];
      for (const mesh of meshes) {
        // Three.js cannot see bounds that the simulation writes.
        mesh.frustumCulled = false;
        scene.add(mesh);
      }
      uvWorldSize = fabric.uvWorldSize;
      look.weaveCells.value.set(...weaveCells(uvWorldSize, netSize));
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

    // Backgrounds and decals belong to part F1, the cursor ring and autofocus to part F4.
    setAsset() {},
    setPointerHit() {},

    applySettings(settings: Readonly<Settings>, _changed: ReadonlySet<SettingKey>) {
      background.set(settings['background.colorA']);
      look.fabricColor.value.set(settings['fabric.color']);
      look.objectColor.value.set(settings['object.color']);
      look.objectRoughness.value = settings['object.roughness'];
      look.objectMetalness.value = settings['object.metalness'];
      look.objectClearcoat.value = settings['object.clearcoat'];
      look.threadThickness.value = settings['fabric.threadThickness'];
      FLUID_IDS.forEach((id, i) => (look.fluidColors.array![i] as Color).set(settings[`fluid.${id}.color`]));
      netSize = settings['fabric.netSize'];
      look.weaveCells.value.set(...weaveCells(uvWorldSize, netSize));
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

    dispose() {
      release();
      look.weaveTile.value.dispose();
      void renderer.dispose();
    },
  };
}
