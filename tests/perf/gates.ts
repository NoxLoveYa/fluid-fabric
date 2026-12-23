// Gates G1 to G4 and G7 of ARCHITECTURE.md section 6, run for one fluid. Each gate records its numbers
// before it asserts, so a failed gate still leaves its measurement. Every gate also asserts that fluid
// really touched the fabric, so that it cannot pass without contact.

import { expect, type Page } from '@playwright/test';
import { TIERS, type TierId } from '../../proto/config';
import { gridTriangles, tubeGrid } from '../../proto/geometry/fabricGrid';
import type { Block } from '../../proto/block';
import type { FluidId } from '../../proto/sim/fluidParams';
import { countInside, densityRatios, meanCompression, percentile } from '../helpers/meshMeasures';
import {
  advance, ALIVE, count, CROSSED, fabric, farthest, gpuLoad, NEAR_FABRIC, neighbourUse, open, particles, play,
  REACHED_OBJECT, setup, share, springCount, TOUCHED_FABRIC, type Record_,
} from './harness';

const SCENE_BOUNDS = { side: 1.6, bottom: -1.8, top: 2 };

export const knotTriangles = () => gridTriangles(tubeGrid(...TIERS.high.tubeGrid));
export async function g1(page: Page, record: Record_, tier: TierId, fluid: FluidId): Promise<void> {
  const { adapter, noErrors } = await open(page);
  const { maxParticles, particleSpacing } = TIERS[tier];
  await setup(page, { tier, scene: 'knot', fabric: 'fishnet', netSize: 0.085, tray: true, fluid });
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
    neighbourCapShare: cap.full / cap.live, springsPerParticle: (await springCount(page)) / live,
    medianMs: percentile(totals, 0.5), p95Ms: percentile(totals, 0.95), passMediansMs: parts,
  };
  await record(`g1_${tier}_${fluid}`, result, true);
  await noErrors();
  expect(live).toBeGreaterThanOrEqual(maxParticles * 0.999);
  expect(Math.min(onFabricBefore, onFabricAfter), 'particles on the fabric').toBeGreaterThan(maxParticles * 0.03);
  expect(result.springsPerParticle, 'springs were simulated').toBeGreaterThan(1);
  expect(result.medianMs).toBeLessThanOrEqual(tier === 'high' ? 4.0 : 1.8);
  if (tier === 'high') expect(result.p95Ms).toBeLessThanOrEqual(5.0);
}

export async function g2(page: Page, record: Record_, fluid: FluidId): Promise<void> {
  const { adapter, noErrors } = await open(page);
  await setup(page, { tier: 'high', scene: 'knot', fabric: 'latex', netSize: 0.085, fluid });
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
  await record(`g2_${fluid}`, result);
  await noErrors();
  expect(emitted).toBe(20000);
  // The contact checks of G2 and G7 are not gate limits. A cohesive fluid piles on itself, so that
  // fewer of its particles ever meet the fabric than of ink.
  expect(result.touchedFabric).toBeGreaterThanOrEqual(fluid === 'ink' ? 0.9 : 0.5);
  expect(Math.min(...pulled), 'the drag moves the fabric').toBeGreaterThanOrEqual(0.2);
  // Nothing can reach the object under closed latex without leaking.
  expect(result.reachedObject).toBeLessThanOrEqual(0.001);
  expect(result.finalShare).toBeLessThanOrEqual(0.001);
}

export async function g3(page: Page, record: Record_, fluid: FluidId): Promise<void> {
  const { adapter, noErrors } = await open(page);
  const runs: Record<string, { emitted: number; touchedFabric: number; reachedObject: number; crossed: number; inside: number; passed: number }> = {};
  const triangles = knotTriangles();
  for (const netSize of [0.085, 0.01]) {
    await setup(page, { tier: 'high', scene: 'knot', fabric: 'fishnet', netSize, fluid });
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
  await record(`g3_${fluid}`, { adapter, ...runs });
  await noErrors();
  for (const run of Object.values(runs)) {
    expect(run.emitted).toBe(8000);
    // A particle that falls straight through an opening is never pushed, so the open net is not at 1.
    expect(run.touchedFabric).toBeGreaterThanOrEqual(0.8);
  }
  expect(runs['0.085']!.reachedObject).toBeGreaterThanOrEqual(0.3);
  expect(runs['0.085']!.reachedObject).toBeLessThanOrEqual(0.9);
  expect(runs['0.01']!.passed).toBeLessThan(0.01);
}

export async function g4(page: Page, record: Record_, fluid: FluidId): Promise<void> {
  const { adapter, noErrors } = await open(page);
  await setup(page, { tier: 'high', scene: 'patch', fabric: 'latex', netSize: 0.085, fluid });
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
  await record(`g4_${fluid}`, result);
  await noErrors();
  expect(resting).toBeGreaterThanOrEqual(0.9 * dropped);
  expect(result.sag).toBeGreaterThanOrEqual(0.02);
  expect(result.sag).toBeLessThanOrEqual(0.2);
  expect(result.residual).toBeLessThanOrEqual(0.005);
}

export async function g7(page: Page, record: Record_, kind: 'fishnet' | 'latex', fluid: FluidId): Promise<void> {
  const { adapter, noErrors } = await open(page);
  await setup(page, { tier: 'high', scene: 'knot', fabric: kind, netSize: 0.085, fluid });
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
  await record(`g7_${kind}_${fluid}`, result);
  await noErrors();
  expect(emitted).toBeGreaterThanOrEqual(59_000);
  expect(emitted).toBeLessThanOrEqual(TIERS.high.maxParticles);
  // Jelly slides off in lumps, and between two pours only a few particles are left on the fabric.
  const jelly = fluid === 'jelly';
  expect(result.touchedFabric).toBeGreaterThanOrEqual(jelly ? 0.5 : 0.8);
  expect(result.fewestOnFabric, 'particles on the fabric in every sampled second').toBeGreaterThan(jelly ? 0 : 100);
  expect(mostPulled, 'the drags move the fabric').toBeGreaterThanOrEqual(0.2);
  expect(guards).toEqual({ particles: 0, vertices: 0 });
  expect(notFinite).toBe(0);
  expect(outside).toBe(0);
  // The limit of the gate: at most 3% of the emitted particles leave at the sides.
  expect(thrownOut, 'drops thrown out of the scene').toBeLessThanOrEqual(0.03 * emitted);
  expect(fabricFarthest).toBeLessThanOrEqual(SCENE_BOUNDS.side);
  // The stricter reading of the gate: no sampled second is above the limit.
  expect(result.worstCompression).toBeLessThanOrEqual(0.05);
}
