// A page with the real stage and the stub simulation. It gives the checks what the app does not offer yet: image
// assets, a second stage on the same renderer, and the counters of the renderer.

import { loadObject, loadWeaveTile } from '../../../src/app/loadObject';
import { createGpuContext } from '../../../src/app/gpuContext';
import { AppState } from '../../../src/app/appState';
import { gravityOf, PointerQueue } from '../../../src/app/frameInput';
import type { OrbitCamera } from '../../../src/app/orbitCamera';
import type { SceneInput } from '../../../src/app/sceneInput';
import { collectErrors, installTestHook } from '../../../src/app/testHook';
import { defaultSettings, SETTINGS_SCHEMA, type SettingKey, type SettingsPatch } from '../../../src/contracts/settings';
import { createStage } from '../../../src/render';
import { createStubSimulation } from '../../../src/stub';

export interface StageChecks {
  /** Draws a test picture and hands it to the stage. `null` takes the picture away. */
  setAsset(slot: 'backgroundImage' | 'objectDecal', picture: 'landscape' | 'badge' | null): Promise<void>;
  /** Swaps the object, which replaces every output. */
  reload(): Promise<void>;
  /** Ends the stage and the simulation, makes new ones, and draws a frame. */
  recreate(): Promise<void>;
  counts(): { readonly textures: number; readonly geometries: number };
}
declare global {
  interface Window {
    stageChecks?: StageChecks;
  }
}

const ALL_KEYS = new Set(Object.keys(SETTINGS_SCHEMA) as SettingKey[]);
const errors = collectErrors();
const canvas = document.querySelector('canvas')!;
const context = await createGpuContext(canvas, new URLSearchParams(location.search).get('backend') === 'webgl2');
const settings = defaultSettings();
const pointers = new PointerQueue();
const object = await loadObject({ kind: 'knot' });
const tile = await loadWeaveTile('fishnet');

async function make() {
  const simulation = await createStubSimulation({ context, object, settings, tier: 'lite', seed: 1 });
  const stage = createStage(context);
  stage.setWeaveTile(tile);
  stage.bind(simulation, object);
  simulation.on('outputsChanged', () => stage.bind(simulation, object));
  stage.applySettings(settings, ALL_KEYS);
  stage.setResolution(innerWidth, innerHeight, 1, 1);
  return { simulation, stage };
}
let current = await make();

function patchSettings(patch: SettingsPatch): void {
  Object.assign(settings, patch);
  const changed = new Set(Object.keys(patch) as SettingKey[]);
  current.simulation.applySettings(settings, changed);
  current.stage.applySettings(settings, changed);
}

function frame(deltaSeconds: number): void {
  const { simulation, stage } = current;
  simulation.step({
    deltaSeconds, timeScale: 1, gravity: gravityOf(settings), cameraForward: [0, 0, -1], pointers: pointers.take(stage.camera),
  });
  stage.render();
}

installTestHook({
  context, canvas, settings, state: new AppState(), patchSettings, frame, settled: async () => {},
  input: { push: (sample, tool) => pointers.push(sample, tool) } as SceneInput,
  camera: {
    set(position, target) {
      current.stage.camera.position.set(...position);
      current.stage.camera.lookAt(...target);
    },
  } as OrbitCamera,
  get stage() {
    return current.stage;
  },
  get simulation() {
    return current.simulation;
  },
}, errors);

window.stageChecks = {
  async setAsset(slot, picture) {
    current.stage.setAsset(slot, picture && (await createImageBitmap(paint(picture))));
  },
  reload: () => current.simulation.loadObject(object),
  async recreate() {
    current.stage.dispose();
    current.simulation.dispose();
    current = await make();
    frame(0);
  },
  counts() {
    const { textures, geometries } = context.renderer.info.memory;
    return { textures, geometries };
  },
};

function paint(picture: 'landscape' | 'badge'): OffscreenCanvas {
  return picture === 'landscape' ? paintLandscape() : paintBadge();
}

/** Hills in mist at dusk. Taller than wide would do as well, but this one tests the crop at the sides. */
function paintLandscape(): OffscreenCanvas {
  const image = new OffscreenCanvas(2048, 1024);
  const pen = image.getContext('2d')!;
  const sky = pen.createLinearGradient(0, 0, 0, 760);
  for (const [at, color] of [[0, '#20344f'], [0.5, '#6d7f95'], [0.8, '#d9a98c'], [1, '#f0cfa8']] as const) sky.addColorStop(at, color);
  pen.fillStyle = sky;
  pen.fillRect(0, 0, 2048, 1024);
  const layers = ['#a99a9d', '#7f7f8d', '#59626f', '#374450', '#1d2a33'];
  layers.forEach((color, layer) => {
    const haze = pen.createLinearGradient(0, 470 + layer * 80, 0, 760 + layer * 90);
    haze.addColorStop(0, color);
    haze.addColorStop(1, layers[Math.max(0, layer - 1)]!);
    pen.fillStyle = haze;
    pen.beginPath();
    pen.moveTo(0, 1024);
    for (let x = 0; x <= 2048; x += 8) {
      const ridge = Math.sin(x * 0.0021 * (1 + layer * 0.3) + layer * 2.1) * 62 + Math.sin(x * 0.0079 + layer * 5) * 20
        + Math.sin(x * 0.031 + layer) * 4;
      pen.lineTo(x, 530 + layer * 88 - ridge);
    }
    pen.lineTo(2048, 1024);
    pen.fill();
  });
  return image;
}

/** A round print with a transparent outside. The letter F shows whether it is mirrored or upside down. */
function paintBadge(): OffscreenCanvas {
  const image = new OffscreenCanvas(512, 512);
  const pen = image.getContext('2d')!;
  pen.fillStyle = '#12365c';
  pen.beginPath();
  pen.arc(256, 256, 250, 0, 7);
  pen.fill();
  pen.fillStyle = '#f5b43a';
  for (let i = 0; i < 24; i++) {
    pen.save();
    pen.translate(256, 256);
    pen.rotate((i * Math.PI) / 12);
    pen.fillRect(-7, -236, 14, 44);
    pen.restore();
  }
  pen.fillRect(180, 130, 52, 252);
  pen.fillRect(180, 130, 170, 52);
  pen.fillRect(180, 232, 130, 48);
  return image;
}
