import { Vector3 } from 'three/webgpu';
import { AppState } from './app/appState';
import { AssetFiles, readImage, type ImageSlot } from './app/assets';
import { chooseTier, createSimulation } from './app/createSimulation';
import { gravityOf, PointerQueue } from './app/frameInput';
import { createGpuContext, describeAdapter, NoGraphicsError } from './app/gpuContext';
import { loadObject, loadWeaveTile } from './app/loadObject';
import { OpeningPour } from './app/openingPour';
import { OrbitCamera } from './app/orbitCamera';
import { isOutOfMemory } from './app/outOfMemory';
import { FILE_SETTINGS } from './app/persistence';
import { levelsOf, QualityController, TierProbe, type FittingTier } from './app/qualityController';
import { SceneInput } from './app/sceneInput';
import { SettingsStore } from './app/settingsStore';
import { addShortcuts } from './app/shortcuts';
import { collectErrors, installTestHook, type Shell } from './app/testHook';
import type { ObjectMeshData, ObjectSource } from './contracts/geometry';
import { TICK_RATE, TIER_SPECS } from './contracts/quality';
import { FLUID_IDS, SETTINGS_SCHEMA, type SettingKey } from './contracts/settings';
import type { PointerHit, SimError, Simulation } from './contracts/simulation';
import { createStage } from './render';
import { createInterface, TOOLS } from './ui';
import { isFirstVisit } from './ui/hint';
import { createLibrary } from './ui/library';
import { describeProblem, hideLoading, notify, showNoGraphics, showStartFailed, showStopped } from './ui/screens';

const parameters = new URLSearchParams(location.search);
const isTest = parameters.get('test') === '1';
const errors = isTest ? collectErrors() : [];
const useStub = parameters.get('sim') === 'stub';
/** Loading that is shorter than this is not worth a message. */
const QUIET_LOADING_MS = 300;
const LOADING_MESSAGE = 'Preparing the scene…';
const EVERY_SETTING: ReadonlySet<SettingKey> = new Set(Object.keys(SETTINGS_SCHEMA) as SettingKey[]);

start().catch((error: unknown) => {
  hideLoading();
  if (error instanceof NoGraphicsError) return showNoGraphics();
  // The screen says it in plain words. The cause is kept for whoever looks into it.
  console.warn(error);
  showStartFailed(error);
});

async function start(): Promise<void> {
  const scene = document.querySelector<HTMLElement>('#scene')!;
  const store = new SettingsStore();
  const settings = store.values;
  const state = new AppState();
  const pointers = new PointerQueue();
  const seed = Number(parameters.get('seed') ?? (isTest ? 1 : Math.floor(Math.random() * 2 ** 31)));
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const files = new AssetFiles();
  /** The user's pictures that are in the scene, for when the stage is made again. */
  const pictures = new Map<ImageSlot, ImageBitmap>();

  /** What `object` was built from. */
  let shown: ObjectSource = { kind: 'knot' };
  let object = await loadObject(shown);
  let canvas = document.querySelector('canvas')!;
  let context = await createGpuContext(canvas, parameters.get('backend') === 'webgl2');
  /** The tier that fits this machine. Null until it has been measured. */
  let fitting: FittingTier | null = null;
  let tier = wantedTier();
  /** The quality setting that `tier` answers. A choice that cannot be built goes back to it. */
  let applied = settings['quality.tier'];
  let quality = new QualityController(levelsOf(tier));
  /** True from a fatal error until the restart is complete. No frame runs in that time. */
  let stopped = false;
  /** Errors that arrive before the scene and its controls are there. They are handled once those are. */
  let early: SimError[] | null = [];
  /** Where the pointer last touched the object or the fabric. */
  let pointed: PointerHit | null = null;
  /** True from the moment the pointer leaves the scene until it comes back. A late answer must not bring the ring back. */
  let away = false;
  let simulation = await build();
  let stage = await openStage();
  watchDevice();

  function wantedTier() {
    const setting = settings['quality.tier'];
    return chooseTier(context, setting === 'auto' && fitting ? fitting : setting, parameters.get('tier'));
  }

  async function build(): Promise<Simulation> {
    const built = await createSimulation({ context, object, settings: { ...settings }, tier, seed }, useStub);
    built.on('outputsChanged', () => stage.bind(built, object));
    built.on('error', (error) => {
      if (built === simulation) handleError(error);
    });
    built.on('pointerHit', (hit) => (pointed = hit.target === 'none' ? null : hit));
    built.on('undoDepth', (undoDepth) => built === simulation && state.update({ undoDepth }));
    return built;
  }

  async function openStage() {
    const opened = createStage(context);
    opened.setWeaveTile(await loadWeaveTile(settings['fabric.type']));
    opened.bind(simulation, object);
    for (const [slot, picture] of pictures) opened.setAsset(slot, picture);
    opened.applySettings(settings, EVERY_SETTING);
    return opened;
  }

  /** The browser takes the graphics device away after sleep, a driver update or a crash. */
  function watchDevice(): void {
    const lost = (message: string) => handleError({ code: 'device-lost', message, fatal: true });
    const watched = context;
    void watched.device?.lost.then(({ reason, message }) => {
      if (reason !== 'destroyed' && watched === context) lost(message);
    });
    canvas.addEventListener('webglcontextlost', () => watched === context && lost('WebGL context lost'));
  }

  function handleError(error: SimError): void {
    if (early) return void early.push(error);
    const { code, message, fatal } = error;
    if (!fatal) {
      notify(describeProblem(code, message), { stays: true, action: { label: 'Reset the scene', run: reset } });
      return;
    }
    if (stopped) return;
    stopped = true;
    input.cancelAll();
    pointers.take(stage.camera);
    library.stop();
    showStopped(code, message, restart);
  }

  /** Everything on the graphics device is made again, on a new canvas. The settings and the view stay. */
  async function restart(lowQuality: boolean): Promise<void> {
    if (lowQuality) store.patch({ 'quality.tier': 'low' });
    // In the queue, so that a change of object or weave meanwhile reaches what is made here, and not what is let go.
    await enqueue(async () => {
      release();
      const fresh = canvas.cloneNode() as HTMLCanvasElement;
      canvas.replaceWith(fresh);
      canvas = fresh;
      context = await createGpuContext(canvas, context.backend === 'webgl2');
      applied = settings['quality.tier'];
      tier = wantedTier();
      quality = new QualityController(levelsOf(tier));
      simulation = await build();
      state.update({ undoDepth: 0 });
      touched = false;
      stage = await openStage();
      watchDevice();
      camera.replaceCamera(stage.camera);
      resize();
      stopped = false;
    });
  }

  /** Frees everything on the graphics device. A lost one can refuse, and nothing of it is used again. */
  function release(): void {
    for (const free of [
      () => simulation.dispose(),
      () => stage.dispose(),
      () => void context.renderer.dispose().catch(() => {}),
      () => context.device?.destroy(),
    ]) {
      try {
        free();
      } catch {
        // The others still have to run.
      }
    }
  }

  /** True when the user has done something in the scene that a new simulation would clear. */
  let touched = false;
  function reset(): void {
    touched = false;
    simulation.dispatch({ type: 'reset', scope: 'all' });
  }

  const camera = new OrbitCamera(stage.camera, () => reducedMotion.matches);
  const input = new SceneInput(scene, { queue: pointers, camera, store, state });
  scene.addEventListener('pointerleave', () => (away = true));
  for (const type of ['pointerenter', 'pointermove'] as const) scene.addEventListener(type, () => (away = false));

  /** The ring shows the size of the tool. Tilt and orbit touch nothing, and a recording shows only the scene. */
  function point(): void {
    const { tool } = state.values;
    const hit = away || tool === 'tilt' || tool === 'orbit' ? null : pointed;
    stage.setPointerHit(hit, library.recording ? 0 : settings[tool === 'pour' ? 'pour.radius' : 'tool.radius']);
  }

  // Loading runs one at a time and in order. The frame loop goes on with the old object until the new one is there.
  let loading: Promise<void> = Promise.resolve();
  let tasks = 0;
  function load(task: () => Promise<void>): void {
    // The screen of a stopped app says what there is to say.
    enqueue(task).catch((error: unknown) => stopped || notify(messageOf(error)));
  }
  function enqueue(task: () => Promise<void>): Promise<void> {
    const slow = setTimeout(() => {
      // Another message stays. A note about a missing file, or an "Undo", matters more than this one.
      const notice = document.querySelector<HTMLElement>('#notice');
      if (!stopped && !library.importing && (notice?.hidden || notice?.textContent === LOADING_MESSAGE)) notify(LOADING_MESSAGE);
    }, QUIET_LOADING_MS);
    tasks++;
    const done = loading.then(task).finally(() => {
      tasks--;
      clearTimeout(slow);
      // The message has done its job, unless another one has taken its place.
      if (document.querySelector('#notice')?.textContent === LOADING_MESSAGE) notify(LOADING_MESSAGE, { seconds: 0.2 });
    });
    loading = done.catch(() => {});
    return done;
  }

  /** `built` is the object of this source, when it is there already. */
  async function showObject(source: ObjectSource, built?: ObjectMeshData): Promise<void> {
    const before = { object, shown };
    try {
      object = built ?? (await loadObject(source));
      shown = source;
      // `object` is set before this, because the stage is bound to it as soon as the simulation has it.
      await simulation.loadObject(object);
    } catch (error) {
      // In a stopped app the restart builds what was chosen. An import is not chosen before it is shown, so it goes.
      if (built || !stopped) ({ object, shown } = before);
      if (!stopped) {
        if (settings['object.kind'] === source.kind) store.patch({ 'object.kind': shown.kind });
        if (isOutOfMemory(error)) handleError({ code: 'out-of-memory', message: messageOf(error), fatal: true });
      }
      throw error;
    }
  }
  async function showPicture(slot: ImageSlot, file: File): Promise<void> {
    const picture = await readImage(file);
    stage.setAsset(slot, picture);
    pictures.get(slot)?.close();
    pictures.set(slot, picture);
  }

  store.subscribe((changed) => {
    if (changed.has('fabric.type')) {
      const type = settings['fabric.type'];
      load(async () => stage.setWeaveTile(await loadWeaveTile(type)));
    }
    if (changed.has('object.kind')) {
      load(async () => {
        // Read here and not above, so that of several quick changes only the last one is built.
        const kind = settings['object.kind'];
        const [file, placement] = [files.get('objectModel'), files.placement];
        if (kind !== 'upload') {
          if (kind !== shown.kind) await showObject({ kind });
        } else if (file && !(shown.kind === 'upload' && shown.file === file && shown.placement === placement)) {
          await showObject({ kind, file, ...(placement && { placement }) });
        }
      });
    }
    // A picture from the last visit is opened when it is first needed.
    for (const { key, needs, slot } of FILE_SETTINGS) {
      if (slot === 'objectModel' || !changed.has(key)) continue;
      load(async () => {
        const file = files.get(slot);
        if (settings[key] === needs && file && !pictures.has(slot)) await showPicture(slot, file);
      });
    }
    if (changed.has('quality.tier') && !stopped) load(() => changeTier());
  });
  async function changeTier(automatic = false): Promise<void> {
    // The restart makes everything anew, and with the setting of then.
    if (stopped) return;
    const setting = settings['quality.tier'];
    // A new simulation of the same tier would only clear the scene.
    if (wantedTier() === tier) {
      applied = setting;
      quality = new QualityController(levelsOf(tier));
      resize();
      return;
    }
    const old = simulation;
    const oldTier = tier;
    tier = wantedTier();
    const built = await build().catch((error: unknown) => {
      tier = oldTier;
      // Or the next free frame would try the same tier again, without end.
      if (automatic) fitting = oldTier as FittingTier;
      // The panel must not show a tier that is not there.
      else if (settings['quality.tier'] === setting) store.patch({ 'quality.tier': applied });
      throw error;
    });
    // The user began to pour while the new simulation was made, and it would clear that.
    if (automatic && touched) {
      tier = oldTier;
      built.dispose();
      return;
    }
    applied = setting;
    simulation = built;
    // What changed while it was built reached only the old one.
    simulation.applySettings(settings, EVERY_SETTING);
    quality = new QualityController(levelsOf(tier));
    state.update({ undoDepth: 0 });
    touched = false;
    stage.bind(simulation, object);
    old.dispose();
    resize();
  }

  const actions = {
    togglePause: () => state.update({ paused: !state.values.paused }),
    toggleSlow: () => store.patch({ 'world.timeScale': settings['world.timeScale'] < 1 ? 1 : 0.25 }),
    undo: () => simulation.dispatch({ type: 'undoTear' }),
    reset,
  };
  const ui = createInterface({
    store, state, actions,
    adapter: () => ({ ...describeAdapter(context), backend: context.backend }),
    onCovered: (covered) => camera.uncover(covered),
  });
  const library = createLibrary({
    slot: ui.library, store, files, seed,
    showPicture: (slot, file) => enqueue(() => showPicture(slot, file)),
    showModel: ({ file, placement, object: placed }) => enqueue(() => showObject({ kind: 'upload', file, placement }, placed)),
    canvas: () => canvas,
    draw() {
      // Without the ring, but with the focus where it is.
      stage.setPointerHit(away ? null : pointed, 0);
      stage.render();
    },
    onCovered: (covered) => camera.uncover(covered),
  });
  addShortcuts({
    ...library.shortcuts,
    ...Object.fromEntries(TOOLS.map(({ id }, i) => [`${i + 1}`, () => state.update({ tool: id })])),
    ...Object.fromEntries(FLUID_IDS.map((fluid, i) => ['qwer'[i]!, () => store.patch({ 'pour.fluid': fluid })])),
    '[': () => ui.resizeTool(-1),
    ']': () => ui.resizeTool(1),
    ' ': actions.togglePause,
    s: actions.toggleSlow,
    z: actions.undo,
    backspace: actions.reset,
    h: ui.toggleHidden,
  });

  /** The picture on the canvas is not the one for its size. */
  let stale = true;
  function resize(): void {
    stale = true;
    const { sharpness, fluidScale, budget } = quality.level;
    simulation.setBudget(budget);
    // A hidden frame has no size, and a view of no size cannot be repaired. The next resize does the work.
    if (innerWidth === 0 || innerHeight === 0) return;
    stage.setResolution(innerWidth, innerHeight, Math.min(devicePixelRatio, TIER_SPECS[tier].maxPixelRatio) * sharpness, fluidScale);
    camera.resize(innerWidth / innerHeight);
  }
  addEventListener('resize', resize);
  resize();

  /** A move to a screen with another pixel density need not resize the window. */
  function watchDensity(): void {
    const density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    density.addEventListener('change', () => {
      resize();
      watchDensity();
    }, { once: true });
  }
  watchDensity();

  const waiting = early;
  early = null;
  waiting.forEach(handleError);

  // ---------- automatic quality ----------

  const probe = new TierProbe();
  /** GPU time of a frame at 60 Hz, or null when the browser does not tell it. */
  let gpuMs: number | null = null;
  let measured = 0;
  function measureGpu(now: number): void {
    if (now - measured < 250) return;
    measured = now;
    void stage.measure().then((render) => {
      const tick = simulation.stats.gpuMsPerTick;
      gpuMs = render === null || tick === null ? null : render + (tick.total * TICK_RATE) / 60;
    });
  }
  function scaleQuality(seconds: number): void {
    if (stopped || tasks > 0 || library.recording) return;
    if (settings['quality.tier'] !== 'auto' || parameters.has('tier')) return;
    if (context.backend === 'webgpu') {
      fitting ??= probe.frame(seconds, gpuMs);
      if (!fitting) return;
      // A new tier clears the scene, so it waits until there is nothing to lose. Until then the levels help.
      if (fitting !== tier && !touched) return load(() => changeTier(true));
    }
    if (quality.frame(seconds, gpuMs)) resize();
  }

  const cameraForward = new Vector3();
  const down = new Vector3();
  function frame(deltaSeconds: number): void {
    if (stopped) return;
    const changed = store.takeChanged();
    if (changed) {
      simulation.applySettings(settings, changed);
      stage.applySettings(settings, changed);
    }
    camera.update(deltaSeconds);
    stage.camera.getWorldDirection(cameraForward);
    const gravity = gravityOf(settings);
    down.set(...gravity).transformDirection(stage.camera.matrixWorldInverse);
    touched ||= pointers.heldTool() !== null;
    ui.frame(deltaSeconds, pointers.heldTool(), down.toArray());
    simulation.step({
      deltaSeconds,
      timeScale: state.values.paused ? 0 : settings['world.timeScale'],
      gravity,
      cameraForward: cameraForward.toArray(),
      pointers: pointers.take(stage.camera),
    });
    if (stopped) return;
    point();
    stage.render();
    stale = false;
  }

  await files.restore();
  library.showFiles();
  await library.openLink();
  await loading;
  hideLoading();
  if (isTest) {
    const shell: Shell = {
      settings, state, input, camera, frame,
      get context() {
        return context;
      },
      get canvas() {
        return canvas;
      },
      get stage() {
        return stage;
      },
      get simulation() {
        return simulation;
      },
      patchSettings: (patch) => store.patch(patch),
      settled: () => loading,
    };
    installTestHook(shell, errors);
    return;
  }
  camera.arrive();
  const opening = new OpeningPour(pointers, isFirstVisit() && !reducedMotion.matches);
  const isTierChosen = () => fitting !== null || context.backend === 'webgl2' || settings['quality.tier'] !== 'auto' || parameters.has('tier');
  let last = performance.now();
  requestAnimationFrame(function loop(now) {
    // Asked for first, so that one exception cannot end the loop for good.
    requestAnimationFrame(loop);
    const seconds = Math.max(0, now - last) / 1000;
    last = now;
    // Behind the import window the scene stands still, so that the preview has the graphics card for itself.
    if (library.importing && !stale) return;
    try {
      measureGpu(now);
      scaleQuality(seconds);
      // Without a size there is no place on the screen to pour at.
      if (innerWidth && innerHeight) opening.frame(seconds, innerWidth / innerHeight, { busy: tasks > 0, chosen: isTierChosen(), touched });
      frame(seconds);
    } catch (error) {
      if (!stopped) console.error(error);
      handleError({ code: 'unstable', message: messageOf(error), fatal: true });
    }
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
