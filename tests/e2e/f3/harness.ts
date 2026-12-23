// A page with the real stage and fluid made by hand. The fabric comes from the source, or with `sim=real` from the real
// simulation, whose mesh is finer.

import { BufferAttribute, BufferGeometry, GPUTimer, Mesh, Raycaster, Vector2, Vector3, type Material } from 'three/webgpu';
import { AppState } from '../../../src/app/appState';
import { gravityOf, PointerQueue } from '../../../src/app/frameInput';
import { createGpuContext } from '../../../src/app/gpuContext';
import { loadObject, loadWeaveTile } from '../../../src/app/loadObject';
import type { OrbitCamera } from '../../../src/app/orbitCamera';
import type { SceneInput } from '../../../src/app/sceneInput';
import { collectErrors, installTestHook } from '../../../src/app/testHook';
import { TIER_SPECS } from '../../../src/contracts/quality';
import {
  defaultSettings, FABRIC_TYPE_PATCH, SETTINGS_SCHEMA, type FabricType, type SettingKey, type SettingsPatch, type TierId,
} from '../../../src/contracts/settings';
import type { PointerHit, Simulation } from '../../../src/contracts/simulation';
import { createStage } from '../../../src/render';

import { Liquid, pour, Skin } from './liquid';

export type SceneName = 'none' | 'pour' | 'hero' | 'two' | 'rope' | 'crossed' | 'string' | 'layers' | 'wedge' | 'touching' | 'flood' | 'threads' | 'cone';

export interface FluidChecks {
  /** Shows another arrangement. `fluid` is an index into FLUID_IDS. */
  show(scene: SceneName, fluid?: number, tier?: TierId): void;
  setType(type: FabricType): Promise<void>;
  resolution(width: number, height: number, fluidScale: number): void;
  /** Pixels of the canvas, RGBA. */
  pixels(): Promise<{ readonly width: number; readonly height: number; readonly data: Uint8ClampedArray }>;
  /** Without the fluid, for comparison. */
  reload(): Promise<void>;
  /** Draws the fabric or leaves it out, to time the difference. `part` is the name of another mesh, or the start of the name of its material. */
  drawFabric(shown: boolean, part?: string): void;
  /** GPU time of each frame in milliseconds, from the first pass to the last. */
  frameTimes(frames: number): Promise<number[]>;
  counts(): { readonly textures: number; readonly geometries: number; readonly programs: number };
  live(): number;
  /** Where the camera stands. */
  eye(): readonly [number, number, number];
  /** What the simulation tells about a pointer at this place on the screen, 0 to 1. Fluid counts as a surface too. */
  pick(x: number, y: number): PointerHit | null;
  hit(hit: PointerHit | null, toolRadius: number): void;
}
declare global {
  interface Window {
    fluidChecks?: FluidChecks;
  }
}

const ALL_KEYS = new Set(Object.keys(SETTINGS_SCHEMA) as SettingKey[]);
const errors = collectErrors();
const canvas = document.querySelector('canvas')!;
const query = new URLSearchParams(location.search);
const context = await createGpuContext(canvas, query.get('backend') === 'webgl2');
const real = query.get('sim') === 'real';
const settings = defaultSettings();
const pointers = new PointerQueue();
const object = await loadObject({ kind: 'knot' });
const fabricTier = (query.get('tier') ?? 'lite') as TierId;
const source = await (real ? (await import('../../../src/sim')).createSimulation : (await import('../../../src/stub')).createStubSimulation)({
  context, object, settings, tier: fabricTier, seed: 1,
});
let liquid = new Liquid(TIER_SPECS.high.particleSpacing);
let tier: TierId = 'high';
let scene: SceneName = 'none';
let fluid = 0;
const simulation = new Proxy(source, {
  get(from, key) {
    if (key === 'outputs') return { ...from.outputs, tier, fluid: liquid.fluid, strings: liquid.strings };
    const value = Reflect.get(from, key) as unknown;
    return typeof value === 'function' ? value.bind(from) : value;
  },
}) as Simulation;
/** The simulation keeps its buffers on the GPU, so the fluid is laid on a copy of the fabric. */
async function copyFabric(): Promise<Skin> {
  const fabric = source.outputs.fabric;
  if (!real) return new Skin(fabric);
  const step = { deltaSeconds: 1 / 60, timeScale: 1, gravity: gravityOf(settings), cameraForward: [0, 0, -1] as const, pointers: [] };
  for (let i = 0; i < 90; i++) source.step(step);
  const read = async (key: 'fabric.position' | 'fabric.normal') => {
    const values = await source.readback(key);
    return new BufferAttribute(values, values.length / fabric.vertexCount);
  };
  return new Skin({ ...fabric, position: await read('fabric.position'), normal: await read('fabric.normal') } as typeof fabric);
}
const skin = await copyFabric();
const solidMesh = new Mesh(new BufferGeometry()
  .setAttribute('position', new BufferAttribute(object.positions, 3))
  .setAttribute('normal', new BufferAttribute(object.normals, 3))
  .setIndex(new BufferAttribute(object.indices, 1)));
const stage = createStage(context);
stage.setWeaveTile(await loadWeaveTile('fishnet'));
stage.bind(simulation, object);
source.on('outputsChanged', () => stage.bind(simulation, object));
stage.applySettings(settings, ALL_KEYS);
stage.setResolution(innerWidth, innerHeight, 1, 1);

const { sin, cos } = Math;
const arrange: Record<SceneName, () => void> = {
  none() {},
  pour: () => pour(liquid, skin, fluid),
  hero: () => pour(liquid, skin, fluid, { at: skin.highest((p) => p.x > 0.1 && p.z > 0.15), rope: 0.028, runs: 12, thick: 1.5, long: 1.2 }),
  two() {
    pour(liquid, skin, 0, { shift: -0.1, runs: 5 });
    pour(liquid, skin, 2, { shift: 0.1, runs: 5 });
  },
  /** One free rope in front of everything. */
  rope: () => [0, 1.6].forEach((x) =>
    liquid.strand((s) => new Vector3(x + sin(s * 7 + liquid.time) * 0.006, 0.45 - s, 1.2), 0.9, () => 0.02, fluid, 1.2)),
  /** A rope of ink and one of glue 0.1 behind it. */
  crossed() {
    liquid.strand((s) => new Vector3(s * 0.7 + 1.285, 0.315 - s * 0.7, 1.25), 0.9, () => 0.02, 0, 0.6);
    liquid.strand((s) => new Vector3(1.915 - s * 0.7, 0.315 - s * 0.7, 1.15), 0.9, () => 0.02, 2, 0.6);
  },
  string() {
    pour(liquid, skin, fluid, { rope: 0, runs: 6, thick: 1.2 });
    const lift = 0.3 + 0.02 * sin(liquid.time * 2);
    const top = skin.at(...skin.top).at;
    const hold = top.clone().add(new Vector3(0.02, lift + 0.05, 0.02));
    liquid.drop(hold, 0.05, fluid);
    [[-0.05, 0.013, 0.0042], [0.015, 0.018, 0.0065], [0.075, 0.01, 0.003]].forEach(([x, thick, thin], k) => {
      const foot = skin.at(skin.top[0], skin.top[1] + x! / skin.size[1]).at.add(new Vector3(0, 0.022, 0));
      liquid.string(hold.clone().add(new Vector3((k - 1) * 0.022, -0.038, 0)), foot, thick!, thin!, fluid);
    });
  },
  /** A strand of four long pieces that thins from one drop to the other in front of the backdrop, each piece with the radius of its far end. */
  cone() {
    const at = (k: number) => new Vector3(1.56 + k * 0.02, 0.3 - k * 0.15, 1.2);
    const radius = (k: number) => 0.03 - k * 0.0062;
    liquid.drop(at(0), 0.045, fluid);
    liquid.drop(at(4), 0.03, fluid);
    for (let k = 0; k < 4; k++) {
      const [a, b, near, far] = [at(k), at(k + 1), radius(k), radius(k + 1)];
      liquid.strings.a.setXYZW(k, a.x, a.y, a.z, near);
      liquid.strings.b.setXYZW(k, b.x, b.y, b.z, fluid + (0.998 * far) / (near + far));
    }
    liquid.strings.count = 4;
  },
  /** On the left in front of the fabric, on the right between fabric and object. */
  layers() {
    const [u, v] = [skin.top[0], skin.top[1]];
    liquid.sheet(skin, [u - 0.3, v - 0.3 / skin.size[1]], [u + 0.3, v - 0.06 / skin.size[1]], () => 0.03, fluid);
    const { spacing } = liquid;
    const inner = new Liquid(spacing);
    inner.sheet(skin, [u - 0.3, v + 0.06 / skin.size[1]], [u + 0.3, v + 0.3 / skin.size[1]], () => spacing * 0.6, fluid);
    for (let i = 0; i < inner.fluid.count; i++) {
      const axis = new Vector3().fromBufferAttribute(inner.fluid.axis, i);
      liquid.add(new Vector3().fromBufferAttribute(inner.fluid.position, i).addScaledVector(axis, -spacing * 1.1 - 0.005), axis, 0.6, fluid);
    }
  },
  /** Fluid that gets thicker from left to right, in front of the backdrop. */
  wedge() {
    const { spacing } = liquid;
    for (let x = -0.3; x < 0.3; x += spacing) {
      const deep = 1 + Math.floor((((x + 0.3) / 0.6) * 0.11) / spacing);
      for (let y = -0.12; y < 0.12; y += spacing) for (let k = 0; k < deep; k++) liquid.add(new Vector3(x + 1.6, y, 1.3 - k * spacing), new Vector3(0, 0, 1), 0.9, fluid);
    }
  },
  /** Two fluids in one pool, side by side. */
  touching() {
    const [u, v] = skin.top;
    const reach = 0.13;
    const height = (x: number, y: number) => {
      const [a, b] = [((x - u) * skin.size[0]) / 0.16, ((y - v) * skin.size[1]) / reach];
      return 0.036 * Math.max(0, 1 - a * a - b * b) ** 0.5;
    };
    const wide = 0.16 / skin.size[0];
    liquid.sheet(skin, [u - wide, v - reach / skin.size[1]], [u + wide, v], height, 0);
    liquid.sheet(skin, [u - wide, v], [u + wide, v + reach / skin.size[1]], height, 2);
  },
  /** Four threads between drops, from a third of a particle down to less than a pixel in the middle. */
  threads: () => [0.0045, 0.003, 0.0015, 0.0005].forEach((thin, k) => {
    const [top, foot] = [0.2, -0.2].map((y) => new Vector3(1.465 + k * 0.09, y, 1.2)) as [Vector3, Vector3];
    for (const end of [top, foot]) liquid.drop(end, 0.032, fluid);
    liquid.string(top, foot, 0.012, thin, fluid);
  }),
  /** Every particle there is, over a large part of the screen: all sides of the object under fluid. */
  flood() {
    const area = skin.size[0] * skin.size[1];
    const max = Math.min(TIER_SPECS[tier].maxParticles, liquid.fluid.maxCount);
    const side = Math.sqrt(area / (max / 2));
    const [nu, nv] = [Math.floor(skin.size[0] / side), Math.floor(skin.size[1] / side)];
    for (let layer = 0; layer < 3; layer++) {
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv && liquid.fluid.count < max; j++) {
        const { at, normal } = skin.at((i + (layer % 2) / 2) / nu, (j + (layer % 2) / 2) / nv);
        liquid.add(at.addScaledVector(normal, (layer + 0.6 + 0.4 * sin(j * 0.3) * cos(i * 0.4)) * liquid.spacing), normal, 0.75, fluid);
      }
    }
  },
};
/** The flood is large, and the GPU does not care whether it moves. */
let still = false;
function refresh(): void {
  if (still) return;
  liquid.clear();
  arrange[scene]();
  liquid.finish();
  still = scene === 'flood';
}

function patchSettings(patch: SettingsPatch): void {
  Object.assign(settings, patch);
  const changed = new Set(Object.keys(patch) as SettingKey[]);
  source.applySettings(settings, changed);
  stage.applySettings(settings, changed);
}

installTestHook({
  context, canvas, settings, state: new AppState(), stage, simulation, patchSettings, settled: async () => {},
  input: { push: (sample, tool) => pointers.push(sample, tool) } as SceneInput,
  camera: {
    set(position, target) {
      stage.camera.position.set(...position);
      stage.camera.lookAt(...target);
    },
  } as OrbitCamera,
  frame(deltaSeconds) {
    const forward = stage.camera.getWorldDirection(new Vector3()).toArray();
    source.step({ deltaSeconds, timeScale: 1, gravity: gravityOf(settings), cameraForward: forward, pointers: pointers.take(stage.camera) });
    liquid.time += deltaSeconds;
    refresh();
    stage.render();
  },
}, errors);

window.fluidChecks = {
  show(next, index = 0, nextTier = 'high') {
    [scene, fluid, still] = [next, index, false];
    const same = nextTier === tier;
    tier = nextTier;
    if (!same) liquid = new Liquid(TIER_SPECS[tier].particleSpacing);
    liquid.time = 1;
    refresh();
    if (!same) stage.bind(simulation, object);
  },
  async setType(type) {
    stage.setWeaveTile(await loadWeaveTile(type));
    patchSettings({ 'fabric.type': type, ...FABRIC_TYPE_PATCH[type] });
  },
  resolution: (width, height, scale) => stage.setResolution(width, height, 1, scale),
  async pixels() {
    const bitmap = await createImageBitmap(await (await fetch(await window.__fluidFabric!.capture())).blob());
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    return pen.getImageData(0, 0, bitmap.width, bitmap.height);
  },
  reload: () => source.loadObject(object),
  drawFabric(shown, wanted = 'fabric-') {
    const { renderer } = context;
    const render = Object.getPrototypeOf(renderer).render.bind(renderer) as typeof renderer.render;
    renderer.render = (scene, camera) => {
      scene.traverse((part) => {
        // The outline has a name of its own, and only the drawn style may show it.
        const found = part.name ? part.name === wanted : ((part as Mesh).material as Material | undefined)?.name?.startsWith(wanted);
        if (found) part.visible = shown;
      });
      return render(scene, camera);
    };
  },
  async frameTimes(frames) {
    const timer = new GPUTimer(context.renderer);
    const times: Promise<{ delta: number } | null>[] = [];
    for (let i = 0; i < frames; i++) {
      timer.begin();
      stage.render();
      times.push(timer.end() as Promise<{ delta: number } | null>);
      if (i % 8 === 7) await Promise.all(times);
    }
    return (await Promise.all(times)).flatMap((time) => (time ? [time.delta] : []));
  },
  counts() {
    const { textures, geometries, programs } = context.renderer.info.memory;
    return { textures, geometries, programs };
  },
  live: () => liquid.fluid.count,
  eye: () => stage.camera.position.toArray(),
  pick(x, y) {
    const ray = new Raycaster();
    stage.camera.updateMatrixWorld();
    ray.setFromCamera(new Vector2(x * 2 - 1, 1 - y * 2), stage.camera);
    const solid = ray.intersectObject(solidMesh)[0];
    let away = solid?.distance ?? Infinity;
    let position = solid?.point;
    const at = new Vector3();
    for (let i = 0; i < liquid.fluid.count; i++) {
      const radius = liquid.fluid.position.getW(i);
      at.fromBufferAttribute(liquid.fluid.position, i);
      const along = at.clone().sub(ray.ray.origin).dot(ray.ray.direction) - radius;
      if (along >= away || ray.ray.distanceSqToPoint(at) > radius ** 2) continue;
      away = along;
      position = ray.ray.at(along, new Vector3());
    }
    if (!position) return null;
    const normal = solid ? solid.normal! : ray.ray.direction.clone().negate();
    return { pointerId: 1, target: 'object', position: position.toArray(), normal: normal.toArray() };
  },
  hit: (hit, toolRadius) => stage.setPointerHit(hit, toolRadius),
};
