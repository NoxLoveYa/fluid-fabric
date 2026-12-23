// changeTier in src/main.ts, run for real with stand-ins for the graphics, the interface and the simulation. A build of a
// simulation is held open here, and things happen meanwhile.

import { PerspectiveCamera } from 'three/webgpu';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Shell } from '../../../src/app/testHook';
import { TIER_SPECS } from '../../../src/contracts/quality';
import type { Settings } from '../../../src/contracts/settings';
import type { SimulationOptions } from '../../../src/contracts/simulation';

interface Build {
  readonly simulation: FakeSimulation;
  finish(): void;
  fail(): void;
}

class FakeSimulation {
  settings: Readonly<Settings>;
  object: unknown;
  disposals = 0;
  readonly stats = { gpuMsPerTick: null };
  constructor(readonly options: SimulationOptions) {
    this.settings = { ...options.settings };
    this.object = options.object;
  }
  applySettings(settings: Readonly<Settings>): void {
    this.settings = { ...settings };
  }
  async loadObject(object: unknown): Promise<void> {
    this.object = object;
  }
  dispose(): void {
    this.disposals++;
  }
  setBudget(): void {}
  dispatch(): void {}
  step(): void {}
  on(): () => void {
    return () => {};
  }
}

const app = vi.hoisted(() => ({
  shell: null as unknown as Shell,
  actions: null as unknown as { undo(): void; reset(): void },
  pixelRatio: 0,
  builds: [] as Build[],
  /** Told of every new build. */
  asked: (() => {}) as () => void,
}));

vi.mock('../../../src/app/createSimulation', () => ({
  chooseTier: (_context: unknown, setting: string) => (setting === 'auto' ? 'medium' : setting),
  createSimulation: (options: SimulationOptions) =>
    new Promise((resolve, reject) => {
      const simulation = new FakeSimulation(options);
      app.builds.push({ simulation, finish: () => resolve(simulation), fail: () => reject(new Error('no memory')) });
      app.asked();
    }),
}));
vi.mock('../../../src/app/gpuContext', () => ({
  NoGraphicsError: class extends Error {},
  createGpuContext: async () => ({ backend: 'webgpu' }),
  describeAdapter: () => ({}),
}));
vi.mock('../../../src/app/loadObject', () => ({
  loadObject: async (source: { kind: string }) => ({ kind: source.kind }),
  loadWeaveTile: async () => ({}),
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
    resize() {}
  },
}));
vi.mock('../../../src/app/sceneInput', () => ({ SceneInput: class {} }));
vi.mock('../../../src/app/shortcuts', () => ({ addShortcuts: () => {} }));
vi.mock('../../../src/app/testHook', () => ({ collectErrors: () => [], installTestHook: (shell: Shell) => (app.shell = shell) }));
vi.mock('../../../src/render', () => ({
  createStage: () => ({
    camera: new PerspectiveCamera(),
    setWeaveTile() {},
    bind() {},
    setAsset() {},
    applySettings() {},
    setResolution: (_width: number, _height: number, ratio: number) => (app.pixelRatio = ratio),
    setPointerHit() {},
    render() {},
  }),
}));
vi.mock('../../../src/ui', () => ({
  TOOLS: [],
  createInterface: ({ actions }: { actions: typeof app.actions }) => {
    app.actions = actions;
    return { frame() {} };
  },
}));
vi.mock('../../../src/ui/library', () => ({
  createLibrary: () => ({ showFiles() {}, async openLink() {}, shortcuts: {}, recording: false }),
}));
vi.mock('../../../src/ui/screens', () => ({
  describeProblem: () => '', hideLoading() {}, notify() {}, showNoGraphics() {}, showStopped() {},
}));

/** The next build that the app asks for, with the count of builds before it. */
function build(index: number): Promise<Build> {
  return new Promise((resolve) => {
    const check = () => app.builds[index] && resolve(app.builds[index]);
    app.asked = check;
    check();
  });
}

const listeners = new Map<string, () => void>();

/** Starts the app on the Medium tier. */
async function start(): Promise<void> {
  vi.resetModules();
  app.builds = [];
  app.shell = null as unknown as Shell;
  const element = { addEventListener() {} };
  vi.stubGlobal('location', { search: '?test=1', href: 'http://localhost/?test=1' });
  vi.stubGlobal('document', { querySelector: (selector: string) => (selector === '#notice' ? null : element) });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
  vi.stubGlobal('addEventListener', (type: string, listener: () => void) => listeners.set(type, listener));
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('innerHeight', 720);
  vi.stubGlobal('devicePixelRatio', 2);
  await import('../../../src/main');
  (await build(0)).finish();
  await vi.waitFor(() => expect(app.shell).not.toBeNull());
}

const frame = () => app.shell.frame(1 / 60);
const current = () => app.shell.simulation as unknown as FakeSimulation;

describe('a change of tier', () => {
  beforeEach(start);

  it('gives the new simulation the settings that changed while it was built', async () => {
    app.shell.patchSettings({ 'quality.tier': 'high' });
    const high = await build(1);
    app.shell.patchSettings({ 'pour.fluid': 'jelly', 'fabric.stretch': 0.2 });
    frame();
    high.finish();
    await app.shell.settled();
    frame();
    expect(current()).toBe(high.simulation);
    expect(current().settings).toEqual(app.shell.settings);
    expect(app.builds[0]!.simulation.disposals).toBe(1);
  });

  it('also holds with a second tier change, an undo, a reset and a change of object meanwhile', async () => {
    app.shell.patchSettings({ 'quality.tier': 'high' });
    const high = await build(1);
    app.actions.undo();
    app.actions.reset();
    app.shell.patchSettings({ 'quality.tier': 'low' });
    app.shell.patchSettings({ 'object.kind': 'sphere' });
    app.shell.patchSettings({ 'tool.strength': 0.2 });
    frame();
    high.finish();
    const low = await build(2);
    app.shell.patchSettings({ 'world.gravity': 3 });
    frame();
    low.finish();
    await app.shell.settled();
    frame();
    expect(current()).toBe(low.simulation);
    expect(current().options.tier).toBe('low');
    expect(current().settings).toEqual(app.shell.settings);
    expect(current().object).toEqual({ kind: 'sphere' });
    expect(app.builds.map(({ simulation }) => simulation.disposals)).toEqual([1, 1, 0]);
  });

  it('keeps the old tier when the new one cannot be built', async () => {
    app.shell.patchSettings({ 'quality.tier': 'high' });
    (await build(1)).fail();
    await app.shell.settled();
    app.pixelRatio = 0;
    listeners.get('resize')!();
    expect(current()).toBe(app.builds[0]!.simulation);
    expect(app.pixelRatio).toBe(TIER_SPECS.medium.maxPixelRatio);
  });
});
