// Gates G1 to G4 and G7 of ARCHITECTURE.md section 6 on the prototype. Each test writes its numbers
// to proto/results.json before it asserts, so a failed gate still leaves its measurement. Every gate also
// asserts that fluid really touched the fabric, so that it cannot pass without contact.

import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { TIERS, type SceneConfig, type TierId } from '../../proto/config';
import { gridTriangles, tubeGrid } from '../../proto/geometry/fabricGrid';
import type { Block } from '../../proto/block';
import type { ScriptName } from '../../proto/script';
import { collectErrors } from '../helpers/errors';
import { countInside, densityRatios, meanCompression, percentile } from '../helpers/meshMeasures';
import { startProductionServer, type AppServer } from '../helpers/server';

const ALIVE = 64;
const REACHED_OBJECT = 128;
const CROSSED = 256;
const NEAR_FABRIC = 512;
const TOUCHED_FABRIC = 1024;
const SCENE_BOUNDS = { side: 1.6, bottom: -1.8, top: 2 };

const RESULTS = fileURLToPath(new URL('../../proto/results.json', import.meta.url));
const SHOTS = fileURLToPath(new URL('../../artifacts/shots/p1/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

async function record(gate: string, values: object, append = false): Promise<void> {
  const all = JSON.parse(await readFile(RESULTS, 'utf8').catch(() => '{}'));
  // Timing gates keep every run, because the load of the machine differs from run to run.
  all[gate] = append ? { runs: [...(all[gate]?.runs ?? []), values] } : values;
  await writeFile(RESULTS, `${JSON.stringify(all, null, 2)}\n`);
}

/** Opens the prototype; the returned function asserts that nothing reported an error. */
async function open(page: Page): Promise<{ adapter: string; noErrors: () => Promise<void> }> {
  const errors = collectErrors(page);
  await page.goto(`${server.url}proto/index.html?test=1`);
  await page.waitForFunction(() => window.__proto !== undefined || window.__protoError !== undefined);
  expect(await page.evaluate(() => window.__protoError)).toBeUndefined();
  const adapter = await page.evaluate(() => window.__proto!.adapter);
  expect(adapter.isFallback, 'software adapter').toBe(false);
  return {
    adapter: adapter.name,
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__proto!.errors))]).toEqual([]);
    },
  };
}

const setup = (page: Page, config: SceneConfig) => page.evaluate((c) => window.__proto!.setup(c), config);
const advance = (page: Page, frames: number) => page.evaluate((n) => window.__proto!.advance(n), frames);
const play = (page: Page, name: ScriptName, limit?: number) =>
  page.evaluate(([n, l]) => window.__proto!.script(n, l ?? undefined), [name, limit ?? null] as const);

async function fabric(page: Page): Promise<Float32Array> {
  return new Float32Array(await page.evaluate(async () => Array.from(await window.__proto!.fabric())));
}

/** All used slots: flags and last position of each, and the positions of the living ones. */
async function particles(page: Page): Promise<{ flags: number[]; position: number[]; alive: Float32Array }> {
  const raw = await page.evaluate(async () => {
    const state = await window.__proto!.particles();
    return { flags: Array.from(state.flags), position: Array.from(state.position) };
  });
  const alive: number[] = [];
  raw.flags.forEach((flags, i) => {
    if (flags & ALIVE) alive.push(...raw.position.slice(i * 4, i * 4 + 4));
  });
  return { ...raw, alive: new Float32Array(alive) };
}

const share = (flags: number[], bit: number, total: number) => flags.filter((f) => f & bit).length / total;
const count = (flags: number[], bits: number) => flags.filter((f) => (f & bits) === bits).length;
const neighbourUse = (page: Page) => page.evaluate(() => window.__proto!.neighbourUse());
const knotTriangles = () => gridTriangles(tubeGrid(...TIERS.high.tubeGrid));

/** Load of the graphics card in percent, from all processes. */
const gpuLoad = () => Number(execFileSync('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).split('\n')[0]);

/** Largest distance of a vertex between two states of the fabric. */
function farthest(a: Float32Array, b: Float32Array): number {
  let most = 0;
  for (let i = 0; i < a.length; i += 4) most = Math.max(most, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!));
  return most;
}

test('the prefix sum of both hash tables matches a sum on the CPU', async ({ page }) => {
  const { noErrors } = await open(page);
  const code = await readFile(new URL('../../proto/wgsl/scan.wgsl', import.meta.url), 'utf8');
  const wrong = await page.evaluate(async (source) => {
    const adapter = (await navigator.gpu.requestAdapter())!;
    const device = await adapter.requestDevice();
    const module = device.createShaderModule({ code: source });
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const results: number[] = [];
    // The sizes of the particle table and the fabric table.
    for (const cells of [131072, 65536]) {
      const input = new Uint32Array(cells).map((_, i) => (Math.imul(i, 2654435761) >>> 29));
      const data = device.createBuffer({ size: cells * 4, usage });
      const sums = device.createBuffer({ size: 514 * 4, usage });
      const staging = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(data, 0, input);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      for (const [entryPoint, groups] of [['scanBlocks', cells / 256], ['scanSums', Math.ceil(cells / 65536)], ['addSums', cells / 256]] as const) {
        const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          // scanSums reads only the block sums.
          entries: [data, sums].map((buffer, binding) => ({ binding, resource: { buffer } })).slice(entryPoint === 'scanSums' ? 1 : 0),
        }));
        pass.dispatchWorkgroups(groups);
      }
      pass.end();
      encoder.copyBufferToBuffer(data, 0, staging, 0, cells * 4);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const output = new Uint32Array(staging.getMappedRange());
      let sum = 0;
      let differences = 0;
      for (let i = 0; i < cells; i++) {
        if (output[i] !== sum) differences++;
        sum += input[i]!;
      }
      results.push(differences);
    }
    device.destroy();
    return results;
  }, code);
  await noErrors();
  expect(wrong).toEqual([0, 0]);
});

for (const tier of ['high', 'medium'] as const satisfies readonly TierId[]) {
  test(`G1 speed without springs, ${tier}`, async ({ page }) => {
    const { adapter, noErrors } = await open(page);
    const { maxParticles, particleSpacing } = TIERS[tier];
    await setup(page, { tier, scene: 'knot', fabric: 'fishnet', netSize: 0.085, tray: true });
    // The tray keeps every particle alive; the pour and the drag run on top of the filled tray.
    const columns = [Math.floor(1.16 / particleSpacing), Math.floor(0.56 / particleSpacing)] as const;
    await page.evaluate((block) => window.__proto!.spawn(block), {
      min: [-0.58, -1.0, -0.28], columns, count: maxParticles, aroundKnot: true,
    } satisfies Block);
    await play(page, 'drag');
    await advance(page, 120);
    const onFabricBefore = count((await particles(page)).flags, ALIVE | NEAR_FABRIC);
    const gpuLoadBefore = gpuLoad();
    const times = await page.evaluate(() => window.__proto!.timedFrames(300));
    const totals = times.map((t) => t.total);
    const state = await particles(page);
    const live = state.alive.length / 4;
    const onFabricAfter = count(state.flags, ALIVE | NEAR_FABRIC);
    const cap = await neighbourUse(page);
    const parts = Object.fromEntries(
      Object.keys(times[0]!.parts).map((label) => [label, percentile(times.map((t) => t.parts[label]!), 0.5)]),
    );
    const result = {
      adapter, at: new Date().toISOString(), gpuLoadBefore, frames: totals.length, particles: live, onFabricBefore, onFabricAfter,
      neighbourCapShare: cap.full / cap.live, medianMs: percentile(totals, 0.5), p95Ms: percentile(totals, 0.95), passMediansMs: parts,
    };
    await record(`g1_${tier}`, result, true);
    await noErrors();
    expect(live).toBeGreaterThanOrEqual(maxParticles * 0.999);
    expect(Math.min(onFabricBefore, onFabricAfter), 'particles on the fabric').toBeGreaterThan(maxParticles * 0.03);
    expect(result.medianMs).toBeLessThanOrEqual(tier === 'high' ? 4.0 : 1.8);
    if (tier === 'high') expect(result.p95Ms).toBeLessThanOrEqual(5.0);
  });
}

test('G2 no leaks through closed latex while dragged', async ({ page }) => {
  const { adapter, noErrors } = await open(page);
  await setup(page, { tier: 'high', scene: 'knot', fabric: 'latex', netSize: 0.085 });
  await advance(page, 60);
  const rest = await fabric(page);
  await play(page, 'g2', 20000);
  const triangles = knotTriangles();
  const inside: number[] = [];
  const pulled: number[] = [];
  let flags: number[] = [];
  for (let second = 0; second < 10; second++) {
    await advance(page, 60);
    const now = await fabric(page);
    pulled.push(farthest(rest, now));
    const state = await particles(page);
    flags = state.flags;
    inside.push(countInside(now, triangles, state.alive));
  }
  // The nozzle emits whole layers, so the last few of the 20,000 leave just after the tenth second.
  await advance(page, 1);
  const last = await particles(page);
  flags = last.flags;
  inside.push(countInside(await fabric(page), triangles, last.alive));
  const emitted = await page.evaluate(() => window.__proto!.emitted());
  const result = {
    adapter, emitted, insideEachSecond: inside, finalShare: inside.at(-1)! / emitted, worstShare: Math.max(...inside) / emitted,
    touchedFabric: share(flags, TOUCHED_FABRIC, emitted), reachedObject: share(flags, REACHED_OBJECT, emitted),
    fabricPulledEachSecond: pulled,
  };
  await record('g2', result);
  await noErrors();
  expect(emitted).toBe(20000);
  expect(result.touchedFabric).toBeGreaterThanOrEqual(0.9);
  expect(Math.min(...pulled), 'the drag moves the fabric').toBeGreaterThanOrEqual(0.2);
  // Nothing can reach the object under closed latex without leaking.
  expect(result.reachedObject).toBeLessThanOrEqual(0.001);
  expect(result.finalShare).toBeLessThanOrEqual(0.001);
});

test('G3 net passes fluid, fine net holds it', async ({ page }) => {
  const { adapter, noErrors } = await open(page);
  const runs: Record<string, { emitted: number; touchedFabric: number; reachedObject: number; crossed: number; inside: number; passed: number }> = {};
  const triangles = knotTriangles();
  for (const netSize of [0.085, 0.01]) {
    await setup(page, { tier: 'high', scene: 'knot', fabric: 'fishnet', netSize });
    await advance(page, 60);
    await play(page, 'pour', 8000);
    await advance(page, 480);
    const emitted = await page.evaluate(() => window.__proto!.emitted());
    const { flags, alive } = await particles(page);
    const reachedObject = share(flags, REACHED_OBJECT, emitted);
    const crossed = share(flags, CROSSED, emitted);
    // Independent of the solver's flags: living particles that are inside the fabric tube now.
    const inside = countInside(await fabric(page), triangles, alive) / emitted;
    runs[netSize] = {
      emitted, touchedFabric: share(flags, TOUCHED_FABRIC, emitted), reachedObject, crossed, inside,
      passed: Math.max(crossed, reachedObject, inside),
    };
  }
  await record('g3', { adapter, ...runs });
  await noErrors();
  for (const run of Object.values(runs)) {
    expect(run.emitted).toBe(8000);
    // A particle that falls straight through an opening is never pushed, so the open net is not at 1.
    expect(run.touchedFabric).toBeGreaterThanOrEqual(0.8);
  }
  expect(runs['0.085']!.reachedObject).toBeGreaterThanOrEqual(0.3);
  expect(runs['0.085']!.reachedObject).toBeLessThanOrEqual(0.9);
  expect(runs['0.01']!.passed).toBeLessThan(0.01);
});

test('G4 ink moves a stretched span and lets it return', async ({ page }) => {
  const { adapter, noErrors } = await open(page);
  await setup(page, { tier: 'high', scene: 'patch', fabric: 'latex', netSize: 0.085 });
  await advance(page, 120);
  const rest = await fabric(page);
  const dropped = 5000;
  await page.evaluate((block) => window.__proto!.spawn(block), { min: [-0.12, 0.012, -0.12], columns: [20, 20], count: dropped } satisfies Block);
  await advance(page, 240);
  const loaded = await fabric(page);
  let sag = 0;
  for (let i = 0; i < rest.length; i += 4) sag = Math.max(sag, rest[i + 1]! - loaded[i + 1]!);
  const { alive, flags } = await particles(page);
  let resting = 0;
  for (let i = 0; i < alive.length; i += 4) {
    if (Math.abs(alive[i]!) <= 0.3 && Math.abs(alive[i + 2]!) <= 0.3 && alive[i + 1]! > -0.25) resting++;
  }
  await page.evaluate(() => window.__proto!.resetFluid());
  await advance(page, 240);
  const result = {
    adapter, particles: dropped, restingOnSpan: resting, touchedFabric: share(flags, TOUCHED_FABRIC, dropped),
    sag, residual: farthest(rest, await fabric(page)),
  };
  await record('g4', result);
  await noErrors();
  expect(resting).toBeGreaterThanOrEqual(0.9 * dropped);
  expect(result.sag).toBeGreaterThanOrEqual(0.02);
  expect(result.sag).toBeLessThanOrEqual(0.2);
  expect(result.residual).toBeLessThanOrEqual(0.005);
});

for (const kind of ['fishnet', 'latex'] as const) {
  test(`G7 stable for 60 s, ${kind}`, async ({ page }) => {
    const { adapter, noErrors } = await open(page);
    await setup(page, { tier: 'high', scene: 'knot', fabric: kind, netSize: 0.085 });
    await advance(page, 60);
    const rest = await fabric(page);
    await play(page, 'g7');
    let outside = 0;
    let notFinite = 0;
    let fabricFarthest = 0;
    let mostAlive = 0;
    const compression: number[] = [];
    const onFabric: number[] = [];
    let flags: number[] = [];
    let mostPulled = 0;
    let worstCapShare = 0;
    for (let second = 0; second < 60; second++) {
      await advance(page, 60);
      const state = await particles(page);
      const { alive } = state;
      flags = state.flags;
      onFabric.push(count(flags, ALIVE | NEAR_FABRIC));
      const cap = await neighbourUse(page);
      if (cap.live > 0) worstCapShare = Math.max(worstCapShare, cap.full / cap.live);
      for (let i = 0; i < alive.length; i += 4) {
        const [x, y, z] = [alive[i]!, alive[i + 1]!, alive[i + 2]!];
        if (![x, y, z].every(Number.isFinite)) notFinite++;
        else if (Math.abs(x) > SCENE_BOUNDS.side || Math.abs(z) > SCENE_BOUNDS.side || y < SCENE_BOUNDS.bottom || y > SCENE_BOUNDS.top) outside++;
      }
      const now = await fabric(page);
      mostPulled = Math.max(mostPulled, farthest(rest, now));
      for (const value of now) {
        if (!Number.isFinite(value)) notFinite++;
        else fabricFarthest = Math.max(fabricFarthest, Math.abs(value));
      }
      mostAlive = Math.max(mostAlive, alive.length / 4);
      compression.push(meanCompression(densityRatios(alive, TIERS.high.particleSpacing)));
    }
    const guards = await page.evaluate(() => window.__proto!.guards());
    const emitted = await page.evaluate(() => window.__proto!.emitted());
    // The solver removes fluid at the sides of the scene, so count it: an unstable run would throw out far more.
    const end = await particles(page);
    const thrownOut = end.flags.filter((f, i) => !(f & ALIVE)
      && Math.max(Math.abs(end.position[i * 4]!), Math.abs(end.position[i * 4 + 2]!)) > SCENE_BOUNDS.side).length;
    const result = {
      adapter, seconds: compression.length, emitted, mostAlive, guards, notFinite, outside, thrownOut, fabricFarthest,
      meanCompression: compression.reduce((a, b) => a + b, 0) / compression.length,
      worstCompression: Math.max(...compression),
      // Slots are a ring, but this run does not fill it, so the latched bit counts every particle.
      touchedFabric: share(flags, TOUCHED_FABRIC, emitted), fewestOnFabric: Math.min(...onFabric), mostPulled, worstCapShare,
    };
    await record(`g7_${kind}`, result);
    await noErrors();
    expect(emitted).toBeGreaterThanOrEqual(59_000);
    expect(emitted).toBeLessThanOrEqual(TIERS.high.maxParticles);
    expect(result.touchedFabric).toBeGreaterThanOrEqual(0.8);
    expect(result.fewestOnFabric, 'particles on the fabric in every sampled second').toBeGreaterThan(100);
    expect(mostPulled, 'the drags move the fabric').toBeGreaterThanOrEqual(0.2);
    expect(guards).toEqual({ particles: 0, vertices: 0 });
    expect(notFinite).toBe(0);
    expect(outside).toBe(0);
    // Not a gate limit: the scripted drags throw about 2%, and an unstable run would throw far more.
    expect(thrownOut, 'drops thrown out of the scene').toBeLessThanOrEqual(0.03 * emitted);
    expect(fabricFarthest).toBeLessThanOrEqual(SCENE_BOUNDS.side);
    // The stricter reading of the gate: no sampled second is above the limit.
    expect(result.worstCompression).toBeLessThanOrEqual(0.05);
  });
}

test('screenshots', async ({ page }) => {
  const { noErrors } = await open(page);
  await mkdir(SHOTS, { recursive: true });
  const shots = [
    { name: 'pour-fishnet', fabric: 'fishnet', script: 'pour', frames: 240 },
    { name: 'pour-latex', fabric: 'latex', script: 'pour', frames: 240 },
    { name: 'drag-while-pouring', fabric: 'latex', script: 'drag', frames: 135 },
  ] as const;
  for (const shot of shots) {
    await setup(page, { tier: 'high', scene: 'knot', fabric: shot.fabric, netSize: 0.085 });
    await advance(page, 60);
    await play(page, shot.script);
    await advance(page, shot.frames);
    await page.evaluate(() => window.__proto!.capture());
    await page.screenshot({ path: `${SHOTS}${shot.name}.png` });
    if (shot.fabric === 'latex') {
      // A drag that lifts the cloth over the nozzle would pour into the tube and hide the fluid.
      const { alive } = await particles(page);
      expect(countInside(await fabric(page), knotTriangles(), alive), shot.name).toBeLessThanOrEqual(0.001 * alive.length / 4);
    }
  }
  await noErrors();
});
