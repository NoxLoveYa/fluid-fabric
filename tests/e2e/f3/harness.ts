// A page with the real stage, the fabric of the stub simulation, and fluid made by hand.

import { Vector3 } from 'three/webgpu';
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
import type { Simulation } from '../../../src/contracts/simulation';
import { createStage } from '../../../src/render';
import { createStubSimulation } from '../../../src/stub';
import { Liquid, pour, Skin } from './liquid';

export type SceneName = 'none' | 'pour' | 'two' | 'rope' | 'crossed' | 'string' | 'layers' | 'wedge' | 'flood';

export interface FluidChecks {
  /** Shows another arrangement. `fluid` is an index into FLUID_IDS. */
  show(scene: SceneName, fluid?: number, tier?: TierId): void;
  setType(type: FabricType): Promise<void>;
  resolution(width: number, height: number, fluidScale: number): void;
  /** Pixels of the canvas, RGBA. */
  pixels(): Promise<{ readonly width: number; readonly height: number; readonly data: Uint8ClampedArray }>;
  /** Without the fluid, for comparison. */
  reload(): Promise<void>;
  counts(): { readonly textures: number; readonly geometries: number };
  live(): number;
}
declare global {
  interface Window {
    fluidChecks?: FluidChecks;
  }
}

const ALL_KEYS = new Set(Object.keys(SETTINGS_SCHEMA) as SettingKey[]);
const errors = collectErrors();
const canvas = document.querySelector('canvas')!;
const context = await createGpuContext(canvas, new URLSearchParams(location.search).get('backend') === 'webgl2');
const settings = defaultSettings();
const pointers = new PointerQueue();
const object = await loadObject({ kind: 'knot' });
const stub = await createStubSimulation({ context, object, settings, tier: 'lite', seed: 1 });
let liquid = new Liquid(TIER_SPECS.high.particleSpacing);
let tier: TierId = 'high';
let scene: SceneName = 'none';
let fluid = 0;
const simulation = new Proxy(stub, {
  get(from, key) {
    if (key === 'outputs') return { ...from.outputs, tier, fluid: liquid.fluid, strings: liquid.strings };
    const value = Reflect.get(from, key) as unknown;
    return typeof value === 'function' ? value.bind(from) : value;
  },
}) as Simulation;
const stage = createStage(context);
stage.setWeaveTile(await loadWeaveTile('fishnet'));
stage.bind(simulation, object);
stub.on('outputsChanged', () => stage.bind(simulation, object));
stage.applySettings(settings, ALL_KEYS);
stage.setResolution(innerWidth, innerHeight, 1, 1);

const { sin, cos } = Math;
const arrange: Record<SceneName, () => void> = {
  none() {},
  pour: () => pour(liquid, new Skin(stub.outputs.fabric), fluid),
  two() {
    const skin = new Skin(stub.outputs.fabric);
    pour(liquid, skin, 0, { shift: -0.1, runs: 5 });
    pour(liquid, skin, 2, { shift: 0.1, runs: 5 });
  },
  /** One free rope in front of everything. */
  rope: () => liquid.strand((s) => new Vector3(sin(s * 7 + liquid.time) * 0.006, 0.45 - s, 1.2), 0.9, () => 0.02, fluid, 1.2),
  /** Two ropes, one 0.1 behind the other. */
  crossed() {
    liquid.strand((s) => new Vector3(s * 0.7 - 0.32, 0.32 - s * 0.7, 1.25), 0.9, () => 0.02, fluid, 0.6);
    liquid.strand((s) => new Vector3(0.32 - s * 0.7, 0.32 - s * 0.7, 1.15), 0.9, () => 0.02, fluid, 0.6);
  },
  string() {
    const skin = new Skin(stub.outputs.fabric);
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
  /** On the left in front of the fabric, on the right between fabric and object. */
  layers() {
    const skin = new Skin(stub.outputs.fabric);
    const [u, v] = [skin.top[0], skin.top[1]];
    liquid.sheet(skin, [u - 0.3, v - 0.3 / skin.size[1]], [u + 0.3, v - 0.06 / skin.size[1]], () => 0.03, fluid);
    const inner = new Liquid(liquid.spacing);
    inner.sheet(skin, [u - 0.3, v + 0.06 / skin.size[1]], [u + 0.3, v + 0.3 / skin.size[1]], () => 0.007, fluid);
    for (let i = 0; i < inner.fluid.count; i++) {
      const axis = new Vector3().fromBufferAttribute(inner.fluid.axis, i);
      liquid.add(new Vector3().fromBufferAttribute(inner.fluid.position, i).addScaledVector(axis, -0.0185), axis, 0.6, fluid);
    }
  },
  /** Fluid that gets thicker from left to right, in front of the backdrop. */
  wedge() {
    const { spacing } = liquid;
    for (let x = -0.3; x < 0.3; x += spacing) {
      const deep = 1 + Math.floor(((x + 0.3) / 0.6) * 9);
      for (let y = -0.12; y < 0.12; y += spacing) for (let k = 0; k < deep; k++) liquid.add(new Vector3(x, y, 1.3 - k * spacing), new Vector3(0, 0, 1), 0.9, fluid);
    }
  },
  /** Every particle there is, over a large part of the screen: all sides of the object under fluid. */
  flood() {
    const skin = new Skin(stub.outputs.fabric);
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
  stub.applySettings(settings, changed);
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
    stub.step({ deltaSeconds, timeScale: 1, gravity: gravityOf(settings), cameraForward: forward, pointers: pointers.take(stage.camera) });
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
  reload: () => stub.loadObject(object),
  counts() {
    const { textures, geometries } = context.renderer.info.memory;
    return { textures, geometries };
  },
  live: () => liquid.fluid.count,
};
