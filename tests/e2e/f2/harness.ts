// A page with the real stage and the stub simulation, and a flat piece of fabric that can be measured on its own.

import type { Material, Mesh } from 'three/webgpu';
import { createGpuContext } from '../../../src/app/gpuContext';
import { gravityOf, PointerQueue } from '../../../src/app/frameInput';
import { loadObject, loadWeaveTile } from '../../../src/app/loadObject';
import type { OrbitCamera } from '../../../src/app/orbitCamera';
import type { SceneInput } from '../../../src/app/sceneInput';
import { AppState } from '../../../src/app/appState';
import { collectErrors, installTestHook } from '../../../src/app/testHook';
import {
  defaultSettings, FABRIC_TYPE_PATCH, SETTINGS_SCHEMA, type FabricType, type SettingKey, type SettingsPatch,
} from '../../../src/contracts/settings';
import { createStage } from '../../../src/render';
import { createStubSimulation } from '../../../src/stub';
import { alphaOfPatch, brightnessOfPatch, compareWeave, flickerOfPatch } from './patch';

export interface FabricChecks {
  /** Changes the weave and applies the settings that belong to it. */
  setType(type: FabricType): Promise<void>;
  setDecal(): Promise<void>;
  /** Swaps the object, which replaces every output. */
  reload(): Promise<void>;
  /** Largest difference between the TSL functions and the contract. */
  compareWeave(type: FabricType): Promise<number>;
  /** Mean brightness of a flat fishnet, seen from this far away. */
  brightness(type: FabricType, distance: number): Promise<number>;
  /** Largest change of a block of 16 x 16 pixels between two frames of a slow turn. */
  flicker(type: FabricType, distance: number): Promise<number>;
  /** Mean opacity of a flat piece that is stretched evenly. */
  alpha(type: FabricType, strain: number): Promise<number>;
  /** Pixels of the strong red that only the decal of `setDecal` has. */
  printedPixels(): Promise<number>;
  /** Share of the canvas pixels that let the page behind show through. */
  translucentPixels(): Promise<number>;
  /** GPU time of a frame with and without the fabric and its fine shadow, in milliseconds. */
  gpuTime(): Promise<{ readonly all: number; readonly rest: number }>;
  counts(): { readonly textures: number; readonly geometries: number };
}
declare global {
  interface Window {
    fabricChecks?: FabricChecks;
  }
}

const ALL_KEYS = new Set(Object.keys(SETTINGS_SCHEMA) as SettingKey[]);
const errors = collectErrors();
const canvas = document.querySelector('canvas')!;
const context = await createGpuContext(canvas, new URLSearchParams(location.search).get('backend') === 'webgl2');
const settings = defaultSettings();
const pointers = new PointerQueue();
const state = new AppState();
const object = await loadObject({ kind: 'knot' });
const simulation = await createStubSimulation({ context, object, settings, tier: 'lite', seed: 1 });
const stage = createStage(context);
stage.setWeaveTile(await loadWeaveTile('fishnet'));
stage.bind(simulation, object);
simulation.on('outputsChanged', () => stage.bind(simulation, object));
stage.applySettings(settings, ALL_KEYS);
stage.setResolution(innerWidth, innerHeight, 1, 1);

function patchSettings(patch: SettingsPatch): void {
  Object.assign(settings, patch);
  const changed = new Set(Object.keys(patch) as SettingKey[]);
  simulation.applySettings(settings, changed);
  stage.applySettings(settings, changed);
}

installTestHook({
  context, canvas, settings, state, stage, simulation, patchSettings, settled: async () => {},
  input: { push: (sample, tool) => pointers.push(sample, tool) } as SceneInput,
  camera: {
    set(position, target) {
      stage.camera.position.set(...position);
      stage.camera.lookAt(...target);
    },
  } as OrbitCamera,
  frame(deltaSeconds) {
    const forward = stage.camera.getWorldDirection(stage.camera.position.clone()).toArray();
    simulation.step({ deltaSeconds, timeScale: 1, gravity: gravityOf(settings), cameraForward: forward, pointers: pointers.take(stage.camera) });
    stage.render();
  },
}, errors);

async function canvasPixels(): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(await (await fetch(await window.__fluidFabric!.capture())).blob());
  const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
  pen.drawImage(bitmap, 0, 0);
  return pen.getImageData(0, 0, bitmap.width, bitmap.height).data;
}

window.fabricChecks = {
  async setType(type) {
    stage.setWeaveTile(await loadWeaveTile(type));
    patchSettings({ 'fabric.type': type, ...FABRIC_TYPE_PATCH[type] });
  },
  async setDecal() {
    const image = new OffscreenCanvas(256, 128);
    const pen = image.getContext('2d')!;
    pen.fillStyle = '#f2d14b';
    pen.fillRect(0, 0, 256, 128);
    pen.fillStyle = '#b3261e';
    pen.fillRect(16, 16, 60, 96);
    stage.setAsset('fabricDecal', await createImageBitmap(image));
  },
  reload: () => simulation.loadObject(object),
  compareWeave: async (type) => compareWeave(context.renderer, await loadWeaveTile(type)),
  brightness: async (type, distance) => brightnessOfPatch(context.renderer, await loadWeaveTile(type), distance),
  flicker: async (type, distance) => flickerOfPatch(context.renderer, await loadWeaveTile(type), distance),
  alpha: async (type, strain) => alphaOfPatch(context.renderer, await loadWeaveTile(type), strain),
  async printedPixels() {
    const data = await canvasPixels();
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i]! > 60 && Math.max(data[i + 1]!, data[i + 2]!) < data[i]! * 0.35) count++;
    return count;
  },
  async translucentPixels() {
    const data = await canvasPixels();
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]! < 255) count++;
    return count / (data.length / 4);
  },
  async gpuTime() {
    const hook = window.__fluidFabric!;
    const render = context.renderer.render.bind(context.renderer);
    let shown = true;
    context.renderer.render = (scene, camera) => {
      scene.traverse((part) => {
        const { name } = ((part as Mesh).material as Material | undefined) ?? { name: '' };
        if (name.startsWith('fabric-') && !(name.endsWith('contact') && settings['fabric.type'] === 'latex')) part.visible = shown;
      });
      return render(scene, camera);
    };
    // Taken in turns, so that a change of the GPU clock hits both.
    const samples: Record<'all' | 'rest', number[]> = { all: [], rest: [] };
    for (let round = 0; round < 6; round++) {
      shown = round % 2 === 0;
      await hook.advance(70);
      samples[shown ? 'all' : 'rest'].push((await hook.renderGpuMs()) ?? 0);
    }
    context.renderer.render = render;
    const middle = (values: number[]) => values.sort((a, b) => a - b)[1]!;
    return { all: middle(samples.all), rest: middle(samples.rest) };
  },
  counts() {
    const { textures, geometries } = context.renderer.info.memory;
    return { textures, geometries };
  },
};
