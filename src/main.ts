import { TIER_SPECS } from './contracts/quality';
import { defaultSettings, SETTINGS_SCHEMA, type SettingKey, type SettingsPatch } from './contracts/settings';
import type { Simulation } from './contracts/simulation';
import { chooseTier, createSimulation } from './app/createSimulation';
import { gravityOf, PointerQueue } from './app/frameInput';
import { createGpuContext } from './app/gpuContext';
import { loadObject, loadWeaveTile } from './app/loadObject';
import { collectErrors, installTestHook, type Shell } from './app/testHook';
import { createStage } from './render';
import { Vector3 } from 'three/webgpu';

const parameters = new URLSearchParams(location.search);
const isTest = parameters.get('test') === '1';
const errors = isTest ? collectErrors() : [];

const useStub = parameters.get('sim') === 'stub';

start().catch((error: unknown) => {
  showNotice(messageOf(error));
  if (!useStub) offerStub();
});

async function start(): Promise<void> {
  const canvas = document.querySelector('canvas')!;
  const context = await createGpuContext(canvas, parameters.get('backend') === 'webgl2');
  const settings = defaultSettings();
  const seed = Number(parameters.get('seed') ?? (isTest ? 1 : Math.floor(Math.random() * 2 ** 31)));
  const pointers = new PointerQueue();

  let object = await loadObject({ kind: 'knot' });
  let tier = chooseTier(context, settings['quality.tier'], parameters.get('tier'));
  let simulation = await build();
  const stage = createStage(context);
  stage.setWeaveTile(await loadWeaveTile(settings['fabric.type']));
  stage.bind(simulation, object);
  stage.applySettings(settings, new Set(Object.keys(SETTINGS_SCHEMA) as SettingKey[]));

  async function build(): Promise<Simulation> {
    const built = await createSimulation({ context, object, settings: { ...settings }, tier, seed }, useStub);
    built.on('outputsChanged', () => stage.bind(built, object));
    built.on('error', (error) => showNotice(error.message));
    built.on('pointerHit', (hit) => stage.setPointerHit(hit.target === 'none' ? null : hit, settings['tool.radius']));
    return built;
  }

  const changed = new Set<SettingKey>();
  // Loading runs one at a time and in order. The frame loop goes on with the old object until the new one is there.
  let loading: Promise<void> = Promise.resolve();
  function load(task: () => Promise<void>): void {
    loading = loading.then(task).catch((error: unknown) => showNotice(messageOf(error)));
  }

  function patchSettings(patch: SettingsPatch): void {
    const before = { ...settings };
    Object.assign(settings, patch);
    for (const key of Object.keys(patch) as SettingKey[]) if (settings[key] !== before[key]) changed.add(key);

    if (settings['fabric.type'] !== before['fabric.type']) {
      const type = settings['fabric.type'];
      load(async () => stage.setWeaveTile(await loadWeaveTile(type)));
    }
    const kind = settings['object.kind'];
    // An upload brings its own file, which part F6 passes on.
    if (kind !== before['object.kind'] && kind !== 'upload') {
      load(async () => {
        object = await loadObject({ kind });
        await simulation.loadObject(object);
      });
    }
    if (settings['quality.tier'] !== before['quality.tier']) {
      load(async () => {
        tier = chooseTier(context, settings['quality.tier'], parameters.get('tier'));
        const old = simulation;
        simulation = await build();
        stage.bind(simulation, object);
        old.dispose();
        resize();
      });
    }
  }

  function resize(): void {
    const { maxPixelRatio, fluidScale } = TIER_SPECS[tier];
    stage.setResolution(innerWidth, innerHeight, Math.min(devicePixelRatio, maxPixelRatio), fluidScale);
  }
  addEventListener('resize', resize);
  resize();

  const cameraForward = new Vector3();
  function frame(deltaSeconds: number): void {
    if (changed.size > 0) {
      const keys = new Set(changed);
      changed.clear();
      simulation.applySettings(settings, keys);
      stage.applySettings(settings, keys);
    }
    stage.camera.getWorldDirection(cameraForward);
    simulation.step({
      deltaSeconds,
      timeScale: settings['world.timeScale'],
      gravity: gravityOf(settings),
      cameraForward: cameraForward.toArray(),
      pointers: pointers.take(stage.camera),
    });
    stage.render();
  }

  if (isTest) {
    const shell: Shell = {
      context, canvas, stage, settings, pointers, patchSettings, frame,
      get simulation() {
        return simulation;
      },
      settled: () => loading,
    };
    installTestHook(shell, errors);
    return;
  }
  let last = performance.now();
  requestAnimationFrame(function loop(now) {
    frame(Math.max(0, now - last) / 1000);
    last = now;
    requestAnimationFrame(loop);
  });
}

function showNotice(message: string): void {
  const notice = document.querySelector<HTMLElement>('#notice')!;
  notice.textContent = message;
  notice.hidden = false;
}

/** Until the real simulations are built, the plain address leads to the stand-in. */
function offerStub(): void {
  const link = document.createElement('a');
  const address = new URL(location.href);
  address.searchParams.set('sim', 'stub');
  link.href = address.href;
  link.textContent = 'Open the stand-in simulation';
  document.querySelector('#notice')!.append('. ', link);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
