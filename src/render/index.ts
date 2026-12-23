// The stage: backdrop, light and object from src/render/scene/, then the fabric and fluid layers.
//
// Every layer is drawn into its own target, in the order that ARCHITECTURE.md section 4 gives. src/render/composite.ts
// then sorts them at every pixel.

import {
  BackSide, Color, DepthTexture, FloatType, GPUTimer, Group, HalfFloatType, HemisphereLight, Mesh, MeshBasicNodeMaterial, NodeMaterial, PerspectiveCamera, RenderTarget, Scene,
} from 'three/webgpu';
import { vec4 } from 'three/tsl';
import type { ObjectMeshData } from '../contracts/geometry';
import { defaultSettings, type SettingKey, type Settings } from '../contracts/settings';
import type { GpuContext, Simulation } from '../contracts/simulation';
import type { Stage } from '../contracts/stage';
import { createComposite } from './composite';
import { createFabricLayer } from './fabric';
import { createFluidLayer } from './fluid';
import { createFrameBatch } from './frameBatch';
import { setFluidCamera } from './fluid/look';
import { createPost } from './post';
import { createBackdrop } from './scene/backdrop';
import { createDecal } from './scene/decal';
import { createEnvironment } from './scene/environment';
import { createKeyLight } from './scene/keyLight';
import { createObjectLayer, createOpenness } from './scene/object';
import { bakeOcclusion, type Occlusion } from './scene/occlusion';
import { RIGS } from './scene/rigs';
import { createToonLook, setToonLine, setToonLook } from './toon/look';

const TIMED_FRAMES = 60;
/** Texels on one side of a reflection cube face. Clear coat and polished metal show every one of them. */
const REFLECTION_SIZE = { webgpu: 512, webgl2: 256 } as const;
/** Share of the light on the paper that comes back up to the object. */
const BOUNCE = 0.3;
/** Brightness of the environment light next to a key light of strength 1. */
const SOFT_LIGHT = 0.55;
/** Bits of `layers`. The shadow camera sees all of them, the camera one at a time. */
const LAYER = { base: 0, cloth: 1, fluidShadow: 2 } as const;
const SAMPLES = 4;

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
  const toon = createToonLook();
  const backdrop = createBackdrop(toon);
  const objectDecal = createDecal();
  const openness = createOpenness();
  const object = createObjectLayer(objectDecal, openness, toon);

  const fabric = createFabricLayer(openness, toon);
  const layers = { object: new Group(), fabric: fabric.group, fluidShadow: new Group() };
  // The fine shadow of the threads lies on the object, below the fluid that touches it.
  layers.object.add(object.mesh, object.outline, backdrop.mesh, fabric.contact);
  scene.add(key.light, key.light.target, bounce, layers.object, layers.fabric, layers.fluidShadow);
  // The fabric has a target of its own, where the object only hides what is behind it.
  const hole = new MeshBasicNodeMaterial();
  hole.outputNode = vec4(0);
  const occluder = new Mesh(object.mesh.geometry, hole);
  occluder.layers.set(LAYER.cloth);
  scene.add(occluder);
  // Cloth behind the object must not lie on its line either.
  const lineHole = new Mesh(object.outline.geometry, new NodeMaterial());
  Object.assign(lineHole.material, { side: BackSide, vertexNode: (object.outline.material as NodeMaterial).vertexNode, fragmentNode: vec4(0) });
  lineHole.layers.set(LAYER.cloth);
  scene.add(lineHole);
  for (const light of [key.light, bounce]) light.layers.enable(LAYER.cloth);
  key.light.shadow.camera.layers.enableAll();
  // One shadow map serves both targets.
  key.light.shadow.autoUpdate = false;

  const camera = new PerspectiveCamera(40, 1, 0.05, 20);
  camera.position.set(0.7, 0.9, 2.9);
  camera.lookAt(0, 0, 0);

  const layerTarget = (name: string) => {
    const target = new RenderTarget(1, 1, { type: HalfFloatType, samples: SAMPLES, depthTexture: new DepthTexture(1, 1, FloatType) });
    target.texture.generateMipmaps = false;
    target.texture.name = name;
    return target;
  };
  const targets = { base: layerTarget('object'), cloth: layerTarget('fabric') };
  const fluid = createFluidLayer(targets.base.depthTexture!);
  const composite = createComposite({
    ...targets, fluid, openness, environment: environment.texture, environmentRotation: scene.environmentRotation, toon,
  });
  const post = createPost(renderer, backend, { ...targets, scene: composite.target.texture, fluid });
  let simulation: Simulation | null = null;
  let occlusion: { readonly of: ObjectMeshData; readonly baked: Occlusion } | null = null;

  const clearColor = new Color();
  const timer = new GPUTimer(renderer);
  const batch = createFrameBatch(context.device);
  const times: Promise<number | null>[] = [];

  function release(): void {
    fabric.release();
    fluid.release();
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
    const strength = settings['light.key'];
    const toLight = key.light.position.clone().normalize().toArray();
    setToonLook(toon, settings, rig, toLight as [number, number, number], renderer.domElement.height);
    lineHole.visible = object.outline.visible;
    fluid.set(settings, toLight, new Color(...rig.key.color).multiplyScalar(strength));
    fabric.set(settings, toLight, strength / (strength + SOFT_LIGHT * settings['light.intensity'] + 1e-3));

    outside.set(settings['background.colorA']).multiplyScalar(rig.backdrop.fill[1] * settings['light.intensity']);
    const upward = Math.sin((rig.key.elevation * Math.PI) / 180) * settings['light.key'];
    const paper = new Color(settings['background.colorA']);
    bounce.groundColor.setRGB(paper.r * rig.key.color[0], paper.g * rig.key.color[1], paper.b * rig.key.color[2]);
    bounce.intensity = BOUNCE * upward;
  }

  return {
    camera,

    bind(next: Simulation, mesh: ObjectMeshData) {
      release();
      simulation = next;
      const { outputs } = next;
      const baked = occlusionOf(mesh);
      openness.bind(baked);
      backdrop.bind(baked);
      object.bind(mesh, outputs.objectFilm, baked);
      occluder.geometry = lineHole.geometry = object.mesh.geometry;

      fabric.bind(outputs.fabric, outputs.threads);
      layers.fabric.traverse((part) => part.layers.set(LAYER.cloth));
      fluid.bind(outputs);
      for (const part of fluid.shadow) part.layers.set(LAYER.fluidShadow);
      layers.fluidShadow.add(...fluid.shadow);
    },

    setWeaveTile: (tile) => fabric.setWeave(tile),

    setAsset(slot, image) {
      if (slot === 'backgroundImage') backdrop.setImage(image);
      if (slot === 'objectDecal') objectDecal.setImage(image);
      if (slot === 'fabricDecal') fabric.setDecalImage(image);
    },

    // A tool radius of 0 moves the focus without showing the ring.
    setPointerHit: post.setPointerHit,

    applySettings(next: Readonly<Settings>, changed: ReadonlySet<SettingKey>) {
      settings = { ...next };
      if (changed.has('light.environment')) environment.show(settings['light.environment']);
      applyScene();
      post.set(settings);
    },

    setResolution(width, height, pixelRatio, fluidScale) {
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const [across, down] = [renderer.domElement.width, renderer.domElement.height];
      for (const target of Object.values(targets)) target.setSize(across, down);
      composite.resize(across, down);
      setToonLine(toon, settings, down);
      post.resize(across, down);
      fluid.resize([Math.max(1, Math.round(across * fluidScale)), Math.max(1, Math.round(down * fluidScale))], [across, down]);
    },

    render: () => batch.run(() => {
      fabric.update();
      // Also without fluid, or the shadow of the last fluid stays.
      fluid.update();
      setFluidCamera(fluid.look, camera);
      timer.begin();
      const { mask } = camera.layers;
      const { background } = scene;
      const [clear, clearAlpha] = [renderer.getClearColor(clearColor), renderer.getClearAlpha()];
      key.light.shadow.needsUpdate = true;
      camera.layers.set(LAYER.base);
      renderer.setRenderTarget(targets.base);
      renderer.render(scene, camera);
      scene.background = null;
      renderer.setClearColor('#000000', 0);
      camera.layers.set(LAYER.cloth);
      renderer.setRenderTarget(targets.cloth);
      renderer.render(scene, camera);
      camera.layers.set(LAYER.base);
      if (fluid.present) fluid.render(renderer, camera);
      composite.render(renderer, settings['style.mode'] === 'toon');
      camera.layers.mask = mask;
      scene.background = background;
      renderer.setClearColor(clear, clearAlpha);
      renderer.setRenderTarget(null);
      post.render(simulation?.stats.ticksLastFrame ?? 0);
      times.push(timer.end().then((result) => result?.delta ?? null));
      if (times.length > TIMED_FRAMES) times.shift();
    }),

    async measure() {
      const known = (await Promise.all(times)).filter((time) => time !== null);
      return known.length === 0 ? null : known.reduce((sum, time) => sum + time, 0) / known.length;
    },

    // The renderer belongs to the context, so whoever made that ends it.
    dispose() {
      release();
      batch.dispose();
      occlusion?.baked.dispose();
      openness.dispose();
      object.dispose();
      objectDecal.dispose();
      backdrop.dispose();
      key.dispose();
      environment.dispose();
      fabric.dispose();
      fluid.dispose();
      composite.dispose();
      post.dispose();
      hole.dispose();
      lineHole.material.dispose();
      for (const target of Object.values(targets)) {
        target.depthTexture!.dispose();
        target.dispose();
      }
    },
  };
}
