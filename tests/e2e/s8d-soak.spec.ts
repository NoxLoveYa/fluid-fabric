// Part S8d: a long session of scripted use from a fixed seed, on WebGPU High and on the WebGL2 fallback. Skipped unless
// S8D_SOAK=1, since it takes many minutes: run it after changing how a simulation is built, swapped or disposed.
// S8D_MINUTES overrides the simulated minutes of both runs.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { FABRIC_TYPE_PATCH, SETTINGS_SCHEMA, type SettingsPatch } from '../../src/contracts/settings';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';
import { trackGpu } from './s8d-resources';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s8d/', import.meta.url));
/** Simulated frames of one cycle: about one minute. */
const CYCLE = 3600;

test.skip(!process.env['S8D_SOAK'], 'set S8D_SOAK=1 to run the soak');

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

/** Defines `window.__soak` in the page: the scripted use and what is measured between equal states. */
function script({ looks, environments }: { looks: Record<string, SettingsPatch>; environments: readonly string[] }): void {
  const app = window.__fluidFabric!;
  const tier = app.backend === 'webgpu' ? 'high' : 'auto';
  const defaults: SettingsPatch = { ...app.getSettings(), 'quality.tier': tier, 'post.grain': 0 };
  const faults: string[] = [];
  let state = 0;
  /** Seeded (mulberry32), from 0 to 1. */
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (low: number, high: number) => low + (high - low) * random();
  let frames = 0;
  const advance = async (count: number) => {
    frames += count;
    await app.advance(count);
  };
  type Tool = 'pour' | 'grab' | 'poke' | 'cut' | 'blow' | 'wipe';
  /** A stroke from one place to another: down, `moves` frames of moving, `hold` frames of holding, up. */
  const stroke = async (tool: Tool, from: number[], to: number[], moves: number, hold = 0) => {
    app.setTool(tool);
    app.pointer({ phase: 'down', x: from[0]!, y: from[1]! });
    await advance(2);
    for (let i = 1; i <= moves; i++) {
      app.pointer({ phase: 'move', x: from[0]! + ((to[0]! - from[0]!) * i) / moves, y: from[1]! + ((to[1]! - from[1]!) * i) / moves });
      await advance(1);
    }
    await advance(hold);
    app.pointer({ phase: 'up', x: to[0]!, y: to[1]! });
    await advance(2);
  };
  const somewhere = () => [between(0.38, 0.66), between(0.22, 0.72)];
  const above = () => [between(0.42, 0.62), between(0.2, 0.42)];
  const patch = async (settings: SettingsPatch, wait: number) => {
    app.patchSettings(settings);
    await advance(wait);
  };

  async function check(after: string): Promise<void> {
    const simulation = app.simulation;
    for (const source of ['fabric.position', 'fluid.position', 'fabric.normal'] as const) {
      const values = await simulation.readback(source);
      if (!values.every(Number.isFinite)) faults.push(`${source} is not finite after ${after}`);
    }
    // The particles and vertices that the guards against NaN have caught since the object was loaded.
    const caught = (simulation as unknown as { badSeen?: number }).badSeen ?? 0;
    if (caught > 0) faults.push(`${caught} caught by the NaN guard after ${after}`);
    if (document.querySelector('.screen')) faults.push(`the app stopped after ${after}`);
    const notice = document.querySelector<HTMLElement>('#notice')!;
    if (!notice.hidden && !/Preparing/.test(notice.textContent!)) faults.push(`notice after ${after}: ${notice.textContent}`);
  }

  const actions: Record<string, () => Promise<void>> = {
    ...Object.fromEntries(['ink', 'water', 'glue', 'jelly'].map((fluid) => [`pour ${fluid}`, async () => {
      app.patchSettings({ 'pour.fluid': fluid as 'ink', 'pour.radius': between(0.015, 0.045) });
      await stroke('pour', above(), above(), 90);
      await advance(30);
    }])),
    ...Object.fromEntries([1, 2, 3].map((n) => [`pull ${n}`, async () => {
      await stroke('grab', somewhere(), somewhere(), 30, 15);
      await advance(30);
    }])),
    ...Object.fromEntries([1, 2].map((n) => [`rip ${n}`, async () => {
      const from = [between(0.5, 0.58), between(0.3, 0.42)];
      await stroke('grab', from, [between(0.85, 0.97), between(0.03, 0.15)], 60, 20);
      await advance(60);
    }])),
    ...Object.fromEntries([1, 2].map((n) => [`cut ${n}`, async () => {
      await stroke('cut', somewhere(), somewhere(), 30);
      await advance(45);
    }])),
    'wipe 1': () => stroke('wipe', somewhere(), somewhere(), 45),
    'wipe 2': () => stroke('wipe', somewhere(), somewhere(), 45),
    blow: () => stroke('blow', somewhere(), somewhere(), 45),
    poke: () => stroke('poke', somewhere(), somewhere(), 20, 10),
    ...Object.fromEntries([1, 2, 3].map((n) => [`undo ${n}`, async () => {
      app.simulation.dispatch({ type: 'undoTear' });
      await advance(20);
    }])),
    ...Object.fromEntries((['fluid', 'fabric', 'stains', 'all'] as const).map((scope) => [`reset ${scope}`, async () => {
      app.simulation.dispatch({ type: 'reset', scope });
      await advance(20);
    }])),
    world: async () => {
      await patch({ 'world.tiltX': between(-60, 60), 'world.tiltZ': between(-60, 60) }, 45);
      await patch({ 'world.tiltX': 0, 'world.tiltZ': 0, 'world.timeScale': 0.25 }, 30);
      await patch({ 'world.timeScale': 1, 'world.gravity': between(2, 16) }, 30);
      await patch({ 'world.gravity': 9.8 }, 1);
    },
  };

  /** The kinds of change that happen a number of times in every cycle, each at a different place in it. */
  const changes = (): [string, () => Promise<void>][] => [
    ...(['nylon', 'lace', 'knit', 'latex', 'fishnet'] as const).map((type): [string, () => Promise<void>] =>
      [`fabric ${type}`, () => patch({ ...looks[type], 'fabric.type': type }, 45)]),
    ...(['sphere', 'vase', 'balloonDog', 'statue', 'knot'] as const).map((kind): [string, () => Promise<void>] =>
      [`object ${kind}`, () => patch({ 'object.kind': kind }, 45)]),
    ...(['medium', 'low', 'high'] as const).map((to): [string, () => Promise<void>] =>
      [`tier ${to}`, () => patch({ 'quality.tier': to }, 45)]),
    ...environments.map((name): [string, () => Promise<void>] =>
      [`light ${name}`, () => patch({ 'light.environment': name as 'studio' }, 45)]),
  ];

  /** The state that every checkpoint is taken in: the default scene, newly built and at rest. */
  async function home(): Promise<void> {
    app.setTool('pour');
    // A change of object and back builds the simulation again, whatever it held.
    await patch({ 'object.kind': 'sphere' }, 1);
    await patch(defaults, 1);
    app.simulation.dispatch({ type: 'reset', scope: 'all' });
    await advance(120);
  }

  Object.assign(window, {
    __soak: {
      home,
      async cycle(index: number, seed: number, cycle: number) {
        state = seed * 65537 + index;
        frames = 0;
        const list = [...Object.entries(actions), ...changes()];
        for (let i = list.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1));
          [list[i], list[j]] = [list[j]!, list[i]!];
        }
        const began = performance.now();
        // Every object, fabric and tier once, then more pours and pulls until the minute is full.
        for (const [name, action] of list) {
          await action();
          await check(name);
        }
        const names = Object.keys(actions).filter((name) => /^(pour|pull|rip|cut|wipe|undo)/.test(name));
        while (frames < cycle) {
          const name = names[Math.floor(random() * names.length)]!;
          await actions[name]!();
          await check(name);
        }
        const ms = (performance.now() - began) / frames;
        await home();
        return { frames, msPerFrame: ms, faults: faults.splice(0) };
      },
      /** The same work at the start and at the end: a pour of ink on the default scene. */
      async bench() {
        const times: number[] = [];
        const gpu: number[] = [];
        app.patchSettings({ 'pour.fluid': 'ink', 'pour.radius': 0.02 });
        for (let round = 0; round < 3; round++) {
          app.simulation.dispatch({ type: 'reset', scope: 'all' });
          app.setTool('pour');
          app.pointer({ phase: 'down', x: 690 / 1280, y: 215 / 720 });
          await app.advance(60);
          const began = performance.now();
          for (let i = 0; i < 12; i++) {
            await app.advance(10);
            const tick = app.simulation.stats.gpuMsPerTick;
            if (tick) gpu.push(tick.total * 2);
          }
          times.push((performance.now() - began) / 120);
          app.pointer({ phase: 'up', x: 690 / 1280, y: 215 / 720 });
          await app.advance(10);
        }
        app.simulation.dispatch({ type: 'reset', scope: 'all' });
        await app.advance(1);
        const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? null;
        const rounds = times.map((t) => +t.toFixed(1));
        return { wallMsPerFrame: median(times)!, gpuMsPerFrame: median(gpu), rounds };
      },
      counts: () => window.__gpu!.counts(),
      /** How many resources of each label, shape and size are alive. */
      kinds() {
        const kinds: Record<string, number> = {};
        for (const { kind, label, shape, bytes } of window.__gpu!.list()) {
          // The renderer numbers its labels.
          const key = `${kind} ${label.replace(/\d+|undefined/g, '#')} ${shape} ${bytes}`;
          kinds[key] = (kinds[key] ?? 0) + 1;
        }
        return kinds;
      },
    },
  });
}

interface Soak {
  home(): Promise<void>;
  kinds(): Record<string, number>;
  cycle(index: number, seed: number, cycle: number): Promise<{ frames: number; msPerFrame: number; faults: string[] }>;
  bench(): Promise<{ wallMsPerFrame: number; gpuMsPerFrame: number | null; rounds: number[] }>;
  counts(): import('./s8d-resources').GpuCounts;
}
declare global {
  interface Window {
    __soak: Soak;
  }
}

/** Memory and objects of the page after a full collection. */
async function memory(page: Page, cdp: CDPSession) {
  for (let i = 0; i < 2; i++) await cdp.send('HeapProfiler.collectGarbage');
  // Finalizers run in a task of their own.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  const heap = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number; embedderHeapUsedSize?: number; backingStorageSize?: number };
  const dom = await cdp.send('Memory.getDOMCounters');
  const workers: (number | null)[] = [];
  for (const worker of page.workers()) {
    workers.push(await worker.evaluate(() => {
      (globalThis as { gc?: () => void }).gc?.();
      const used = (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
      return used ? +(used / 2 ** 20).toFixed(1) : null;
    }));
  }
  const mb = (bytes = 0) => +(bytes / 2 ** 20).toFixed(1);
  return {
    heapMb: mb(heap.usedSize), buffersMb: mb(heap.backingStorageSize), embedderMb: mb(heap.embedderHeapUsedSize),
    nodes: dom.nodes, listeners: dom.jsEventListeners, workers: workers.length, workerHeapMb: workers,
  };
}

test.use({ launchOptions: { args: ['--js-flags=--expose-gc', '--enable-precise-memory-info'] } });

for (const { backend, minutes, query } of [
  { backend: 'webgpu', minutes: 10, query: '' },
  { backend: 'webgl2', minutes: 3, query: '&backend=webgl2' },
]) test(`a long session on ${backend} leaves nothing behind`, async ({ page }) => {
  const cycles = Number(process.env['S8D_MINUTES'] ?? minutes);
  test.setTimeout(cycles * 600_000);
  const errors = collectErrors(page);
  await trackGpu(page);
  await page.goto(`${server.url}?test=1${query}`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(() => window.__fluidFabric!.ready);
  const cdp = await page.context().newCDPSession(page);
  const environments = (SETTINGS_SCHEMA['light.environment'] as { readonly options: readonly string[] }).options;
  await page.evaluate(script, { looks: FABRIC_TYPE_PATCH, environments });
  await page.evaluate(() => window.__soak.home());

  // The first cycle warms every cache: every object, fabric, weave tile, tier and pipeline has been used after it.
  const seed = 7;
  const run = (index: number) => page.evaluate(({ index, seed, cycle }) => window.__soak.cycle(index, seed, cycle), { index, seed, cycle: CYCLE });
  const faults = (await run(0)).faults;
  // The memory first: its collection takes what was dropped without destroy() off the count.
  const first = { memory: await memory(page, cdp), gpu: await page.evaluate(() => window.__soak.counts()) };
  const before = await page.evaluate(() => window.__soak.bench());
  const atStart = await page.evaluate(() => window.__soak.kinds());
  console.log(`${backend} warm`, JSON.stringify(first), 'bench', JSON.stringify(before));

  const checkpoints = [first];
  for (let index = 1; index <= cycles; index++) {
    const cycle = await run(index);
    faults.push(...cycle.faults);
    const at = { memory: await memory(page, cdp), gpu: await page.evaluate(() => window.__soak.counts()) };
    checkpoints.push(at);
    console.log(
      `${backend} minute ${index}: ${cycle.frames} frames, ${cycle.msPerFrame.toFixed(1)} ms/frame, faults ${cycle.faults.length}`,
      JSON.stringify(at),
    );
  }
  const after = await page.evaluate(() => window.__soak.bench());
  const atEnd = await page.evaluate(() => window.__soak.kinds());
  const changed = [...new Set([...Object.keys(atStart), ...Object.keys(atEnd)])].filter((key) => atStart[key] !== atEnd[key]);
  console.log(`${backend} resources whose number changed`, JSON.stringify(changed.map((key) => [key, atStart[key] ?? 0, atEnd[key] ?? 0])));
  console.log(`${backend} bench at the start`, JSON.stringify(before), 'at the end', JSON.stringify(after));
  console.log(`${backend} faults`, JSON.stringify([...new Set(faults)]));

  // The scene after the soak and a reset, next to a fresh start.
  await page.evaluate(() => window.__soak.home());
  const used = await page.evaluate(() => window.__fluidFabric!.capture());
  const fresh = await page.context().newPage();
  const freshErrors = collectErrors(fresh);
  await fresh.goto(`${server.url}?test=1${query}`);
  await fresh.waitForFunction(() => window.__fluidFabric !== undefined);
  const start = await fresh.evaluate(async (backend) => {
    const app = window.__fluidFabric!;
    await app.ready;
    app.patchSettings({ 'quality.tier': backend === 'webgpu' ? 'high' : 'auto', 'post.grain': 0 });
    await app.advance(120);
    return app.capture();
  }, backend);
  const pair = await fresh.evaluate(async ([used, start]) => {
    const [a, b] = await Promise.all([used, start].map(async (url) => createImageBitmap(await (await fetch(url!)).blob())));
    const canvas = new OffscreenCanvas(a!.width + b!.width + 8, a!.height);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(a!, 0, 0);
    context.drawImage(b!, a!.width + 8, 0);
    const [left, right] = [context.getImageData(0, 0, a!.width, a!.height).data, context.getImageData(a!.width + 8, 0, b!.width, b!.height).data];
    let differ = 0;
    for (let i = 0; i < left.length; i += 4) {
      if (Math.abs(left[i]! - right[i]!) + Math.abs(left[i + 1]! - right[i + 1]!) + Math.abs(left[i + 2]! - right[i + 2]!) > 30) differ++;
    }
    context.fillStyle = '#000a';
    context.fillRect(0, 0, 300, 34);
    context.fillRect(a!.width + 8, 0, 300, 34);
    context.fillStyle = '#fff';
    context.font = '20px sans-serif';
    context.fillText('after the soak and a reset', 10, 24);
    context.fillText('fresh start', a!.width + 18, 24);
    const png = await canvas.convertToBlob();
    const bytes = new Uint8Array(await png.arrayBuffer());
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return { png: btoa(text), differ: differ / (left.length / 4) };
  }, [used, start]);
  await mkdir(SHOTS, { recursive: true });
  await writeFile(`${SHOTS}soak-end-${backend}.png`, Buffer.from(pair.png, 'base64'));
  console.log(`${backend} share of pixels that differ from a fresh start`, pair.differ.toFixed(4));

  expect(errors).toEqual([]);
  expect(freshErrors).toEqual([]);
  expect(await page.evaluate(() => window.__fluidFabric!.errors)).toEqual([]);
  expect(faults).toEqual([]);
  const last = checkpoints.at(-1)!;
  for (const { gpu } of checkpoints) {
    expect({ ...gpu, collected: 0 }, 'GPU objects alive between equal states').toEqual({ ...first.gpu, collected: 0 });
  }
  expect(last.memory.workers, 'workers alive').toBe(first.memory.workers);
  expect(last.memory.nodes, 'DOM nodes').toBeLessThan(first.memory.nodes + 100);
  expect(last.memory.listeners, 'event listeners').toBeLessThan(first.memory.listeners + 10);
  expect(last.memory.heapMb, 'JS heap').toBeLessThan(first.memory.heapMb * 1.15 + 5);
  expect(last.memory.buffersMb, 'array buffers').toBeLessThan(first.memory.buffersMb * 1.15 + 5);
  if (before.gpuMsPerFrame !== null) expect(after.gpuMsPerFrame!).toBeLessThan(before.gpuMsPerFrame * 1.3 + 0.2);
  expect(after.wallMsPerFrame, 'wall time of a frame').toBeLessThan(before.wallMsPerFrame * 1.5 + 2);
});
