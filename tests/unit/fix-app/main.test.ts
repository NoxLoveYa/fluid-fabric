// src/main.ts run for real, with stand-ins for the graphics, the interface and the simulation: restarts, failures and what
// happens meanwhile.

import { PerspectiveCamera } from 'three/webgpu';
import { afterEach, expect, it, vi } from 'vitest';
import type { Shell } from '../../../src/app/testHook';
import type { SimError, SimulationOptions } from '../../../src/contracts/simulation';

class FakeSimulation {
  object: unknown;
  readonly stats = { gpuMsPerTick: null };
  private readonly listeners = new Map<string, (value: unknown) => void>();
  constructor(readonly options: SimulationOptions) {
    this.object = options.object;
  }
  applySettings(): void {}
  async loadObject(object: unknown): Promise<void> {
    await app.accept(object);
    this.object = object;
  }
  readonly dispose = vi.fn();
  setBudget(): void {}
  dispatch(): void {}
  step(): void {}
  on(event: string, listener: (value: unknown) => void): () => void {
    this.listeners.set(event, listener);
    return () => {};
  }
  fail(error: Partial<SimError>): void {
    this.listeners.get('error')!({ code: 'device-lost', message: 'gone', fatal: true, ...error });
  }
}

const app = vi.hoisted(() => ({
  shell: null as unknown as Shell,
  /** Settles a build of a simulation. Each test says how. */
  builds: (async () => {}) as (options: unknown) => Promise<void>,
  accept: (async () => {}) as (object: unknown) => Promise<void>,
  tile: (async () => ({})) as () => Promise<unknown>,
  simulations: [] as unknown[],
  stages: [] as { dispose: () => void }[],
  contexts: [] as { renderer: { dispose: () => unknown }; device: { destroy: () => void } }[],
  binds: [] as [unknown, unknown][],
  notices: [] as string[],
  notice: { hidden: true, textContent: '' },
  stopped: [] as string[],
  restart: null as unknown as (lowQuality: boolean) => Promise<void>,
  startFailures: [] as unknown[],
  frames: [] as ((now: number) => void)[],
  renderFails: false,
  cameraResizes: 0,
  resolutions: 0,
  pixelRatio: 0,
  /** Who waits for the screen to change its pixel density. */
  density: [] as { query: string; listener: () => void }[],
}));

vi.mock('../../../src/app/createSimulation', () => ({
  chooseTier: (_context: unknown, setting: string) => (setting === 'auto' ? 'medium' : setting),
  createSimulation: async (options: SimulationOptions) => {
    const simulation = new FakeSimulation(options);
    app.simulations.push(simulation);
    await app.builds(options);
    return simulation;
  },
}));
vi.mock('../../../src/app/gpuContext', () => ({
  NoGraphicsError: class extends Error {},
  createGpuContext: async () => {
    const context = {
      backend: 'webgpu', renderer: { dispose: vi.fn(async () => {}) },
      device: { destroy: vi.fn(), lost: new Promise(() => {}) },
    };
    app.contexts.push(context);
    return context;
  },
  describeAdapter: () => ({}),
}));
vi.mock('../../../src/app/loadObject', () => ({
  loadObject: async (source: { kind: string }) => ({ kind: source.kind }),
  loadWeaveTile: () => app.tile(),
}));
vi.mock('../../../src/app/assets', () => ({
  AssetFiles: class {
    async restore() {}
    get() {}
  },
  readImage: async () => ({}),
}));
vi.mock('../../../src/app/orbitCamera', () => ({
  OrbitCamera: class {
    update() {}
    resize() { app.cameraResizes++; }
    arrive() {}
    replaceCamera() {}
  },
}));
vi.mock('../../../src/app/sceneInput', () => ({ SceneInput: class { cancelAll() {} } }));
vi.mock('../../../src/app/shortcuts', () => ({ addShortcuts: () => {} }));
vi.mock('../../../src/app/testHook', () => ({ collectErrors: () => [], installTestHook: (shell: Shell) => (app.shell = shell) }));
vi.mock('../../../src/render', () => ({
  createStage: () => {
    const stage = {
      camera: new PerspectiveCamera(),
      setWeaveTile() {},
      bind: (simulation: unknown, object: unknown) => void app.binds.push([simulation, object]),
      dispose: vi.fn(),
      async measure() { return null; },
      setAsset() {},
      applySettings() {},
      setResolution: (_width: number, _height: number, ratio: number) => {
        app.resolutions++;
        app.pixelRatio = ratio;
      },
      setPointerHit() {},
      render() {
        if (app.renderFails) throw new Error('render failed');
      },
    };
    app.stages.push(stage);
    return stage;
  },
}));
vi.mock('../../../src/ui', () => ({ TOOLS: [], createInterface: () => ({ frame() {} }) }));
vi.mock('../../../src/ui/hint', () => ({ isFirstVisit: () => false }));
let library: Parameters<typeof import('../../../src/ui/library').createLibrary>[0];
vi.mock('../../../src/ui/library', () => ({
  createLibrary: (parts: typeof library) => (library = parts, { showFiles() {}, async openLink() {}, shortcuts: {}, recording: false, importing: false, stop() {} }),
}));
vi.mock('../../../src/ui/screens', () => ({
  describeProblem: () => '',
  hideLoading() {},
  notify: (message: string) => {
    app.notices.push(message);
    Object.assign(app.notice, { hidden: false, textContent: message });
  },
  showNoGraphics() {},
  showStartFailed: (error: unknown) => void app.startFailures.push(error),
  showStopped: (code: string, _detail: string, restart: typeof app.restart) => {
    app.stopped.push(code);
    app.restart = restart;
  },
}));

const listeners = new Map<string, () => void>();
const oom = () => Object.assign(new Error('no room'), { code: 'out-of-memory' });
/** A promise that waits until it is let go. */
function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/** Loads main.ts anew. With `test=1` the shell drives it, without it the frame loop does. */
async function start({ search = '?test=1', ready = true } = {}): Promise<void> {
  vi.resetModules();
  Object.assign(app, {
    shell: null, simulations: [], stages: [], contexts: [], binds: [], notices: [], stopped: [], startFailures: [], frames: [],
    renderFails: false, cameraResizes: 0, resolutions: 0, restart: null, density: [],
  });
  Object.assign(app.notice, { hidden: true, textContent: '' });
  const element: Record<string, unknown> = { addEventListener() {}, replaceWith() {}, cloneNode: () => element };
  vi.stubGlobal('location', { search, href: `http://localhost/${search}` });
  vi.stubGlobal('document', { querySelector: (selector: string) => (selector === '#notice' ? app.notice : element) });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    addEventListener: (_type: string, listener: () => void) => query.startsWith('(resolution') && app.density.push({ query, listener }),
  }));
  vi.stubGlobal('addEventListener', (type: string, listener: () => void) => listeners.set(type, listener));
  vi.stubGlobal('requestAnimationFrame', (next: (now: number) => void) => app.frames.push(next));
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('innerHeight', 720);
  vi.stubGlobal('devicePixelRatio', 1);
  await import('../../../src/main');
  if (ready) await vi.waitFor(() => expect(app.shell ?? app.frames[0]).toBeTruthy());
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.assign(app, { builds: async () => {}, accept: async () => {}, tile: async () => ({}) });
});

const current = () => app.shell.simulation as unknown as FakeSimulation;
const simulations = () => app.simulations as FakeSimulation[];
/** Every queued change, and what those queued in turn. */
async function settled(): Promise<void> {
  for (let i = 0; i < 3; i++) await app.shell.settled();
}

it('a restart gives a change of object that comes meanwhile to the new simulation and stage', async () => {
  await start();
  current().fail({});
  const building = gate();
  app.builds = () => building.wait;
  const done = app.restart(false);
  await vi.waitFor(() => expect(simulations()).toHaveLength(2));
  app.shell.patchSettings({ 'object.kind': 'sphere' });
  building.open();
  await done;
  await settled();
  const [simulation, object] = app.binds.at(-1)!;
  expect(simulation).toBe(simulations()[1]);
  expect((object as { kind: string }).kind).toBe('knot');
  expect(current().object).toEqual({ kind: 'sphere' });
});

it('a restart frees the old renderer and device, also when the first clean-up throws', async () => {
  await start();
  const [simulation, stage, context] = [current(), app.stages[0]!, app.contexts[0]!];
  simulation.dispose.mockImplementation(() => {
    throw new Error('lost');
  });
  simulation.fail({});
  await app.restart(false);
  for (const freed of [simulation.dispose, stage.dispose, context.renderer.dispose, context.device.destroy]) {
    expect(freed).toHaveBeenCalledTimes(1);
  }
});

it('does not try a tier again that could not be built automatically', async () => {
  app.builds = async (options) => {
    if ((options as SimulationOptions).tier === 'high') throw new Error('Out of graphics memory');
  };
  await start({ search: '' });
  let now = performance.now();
  for (let i = 0; i < 700; i++) {
    now += 4;
    app.frames.at(-1)!(now);
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  }
  expect(simulations().map(({ options }) => options.tier)).toEqual(['medium', 'high']);
  expect(app.notices).toEqual(['Out of graphics memory']);
});

it('keeps the scene for a quality choice that changes nothing', async () => {
  await start();
  app.shell.patchSettings({ 'quality.tier': 'medium' });
  await settled();
  expect(simulations()).toHaveLength(1);
});

it('shows the earlier quality again when the chosen one cannot be built', async () => {
  await start();
  app.builds = async () => {
    throw new Error('no memory');
  };
  app.shell.patchSettings({ 'quality.tier': 'high' });
  await settled();
  expect(app.shell.settings['quality.tier']).toBe('auto');
  expect(simulations()).toHaveLength(2);
});

it('one exception in a frame stops the scene with a screen, and the loop goes on', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await start({ search: '' });
  app.renderFails = true;
  const asked = app.frames.length;
  app.frames.at(-1)!(performance.now() + 16);
  app.frames.at(-1)!(performance.now() + 32);
  expect(app.frames).toHaveLength(asked + 2);
  expect(app.stopped).toEqual(['unstable']);
});

it('tries an object again that the simulation refused', async () => {
  await start();
  app.accept = vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue(undefined);
  app.shell.patchSettings({ 'object.kind': 'sphere' });
  await settled();
  expect(app.shell.settings['object.kind']).toBe('knot');
  app.shell.patchSettings({ 'object.kind': 'sphere' });
  await settled();
  expect(current().object).toEqual({ kind: 'sphere' });
});

it('shows the out-of-memory screen when an object does not fit, and keeps the earlier one', async () => {
  await start();
  app.accept = async () => {
    throw oom();
  };
  app.shell.patchSettings({ 'object.kind': 'sphere' });
  await settled();
  expect(app.stopped).toEqual(['out-of-memory']);
  expect(app.shell.settings['object.kind']).toBe('knot');
  expect(app.notices).toEqual([]);
});

it('hands the reason of a failed start to the start screen', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  app.builds = async () => {
    throw oom();
  };
  await start({ ready: false });
  await vi.waitFor(() => expect(app.startFailures).toHaveLength(1));
  expect((app.startFailures[0] as { code: string }).code).toBe('out-of-memory');
});

it('gives a restart that runs out of memory to the screen', async () => {
  await start();
  current().fail({});
  app.builds = async () => {
    throw oom();
  };
  await expect(app.restart(false)).rejects.toMatchObject({ code: 'out-of-memory' });
});

it('keeps an error that arrives while the stage opens', async () => {
  const tile = gate();
  app.tile = () => tile.wait;
  await start({ ready: false });
  await vi.waitFor(() => expect(app.stages).toHaveLength(1));
  (app.simulations[0] as FakeSimulation).fail({});
  expect(app.stopped).toEqual([]);
  tile.open();
  await vi.waitFor(() => expect(app.stopped).toEqual(['device-lost']));
});

it('does not write "Preparing" over another message', async () => {
  await start();
  vi.useFakeTimers();
  Object.assign(app.notice, { hidden: false, textContent: 'A file is missing' });
  const loading = gate();
  app.accept = () => loading.wait;
  app.shell.patchSettings({ 'object.kind': 'sphere' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(app.notices).toEqual([]);
  loading.open();
  await settled();
});

it('draws with the pixel density of the screen that the window is moved to', async () => {
  await start();
  for (const ratio of [1.5, 1.25]) {
    vi.stubGlobal('devicePixelRatio', ratio);
    app.density.at(-1)!.listener();
    expect(app.pixelRatio).toBe(ratio);
  }
  expect(app.density.map(({ query }) => query)).toEqual(['(resolution: 1dppx)', '(resolution: 1.5dppx)', '(resolution: 1.25dppx)']);
});

it('leaves the view alone while the window has no size', async () => {
  await start();
  const [views, sizes] = [app.cameraResizes, app.resolutions];
  vi.stubGlobal('innerWidth', 0);
  listeners.get('resize')!();
  expect([app.cameraResizes, app.resolutions]).toEqual([views, sizes]);
});

it('an import that the lost graphics device cuts off is left out after the restart', async () => {
  await start();
  const before = current();
  // The simulation refuses once its device is gone.
  const loading = gate();
  const reached = gate();
  app.accept = async () => {
    reached.open();
    await loading.wait;
    throw new Error('device lost');
  };
  const imported = library.showModel({ file: new File(['x'], 'mine.obj'), placement: undefined as never, object: { kind: 'imported' } as never });
  const refused = expect(imported).rejects.toThrow('device lost');
  await reached.wait;
  before.fail({});
  loading.open();
  await refused;
  app.accept = async () => {};
  await app.restart(false);
  await settled();
  expect(app.binds.at(-1)![1]).toEqual({ kind: 'knot' });
  expect(current().object).toEqual({ kind: 'knot' });
});
