// Part S4: contact between fluid and fabric, through the real interface.

import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { FABRIC_TYPES, type FabricType } from '../../src/contracts/settings';
import { FINENESS, openingClearance, threadHalfWidth } from '../../src/contracts/weave';
import type { AppServer } from '../helpers/server';
import { FRAME } from './s4/objects';
import { startCouplingServer } from './s4/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s4/', import.meta.url));
/** A second copy of the pictures, when the caller names a folder. */
const COPIES = process.env.SHOTS_COPY;
/** Over the top of the front strand of the knot: a pour here falls on it from the pour height. */
const ON_KNOT = [0.35, 1.2] as const;
/** Over the highest point of the knot, on a strand further back. */
const CREST = [-0.19, 1.41] as const;

async function record(name: string, result: unknown): Promise<void> {
  console.log(`${name} ${JSON.stringify(result)}`);
}

async function shoot(name: string, url: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  const path = join(SHOTS, `${name}.png`);
  await writeFile(path, Buffer.from(url.split(',')[1]!, 'base64'));
  if (COPIES) {
    await mkdir(COPIES, { recursive: true });
    await copyFile(path, join(COPIES, `${name}.png`));
  }
}

test.describe('coupling', () => {
  let server: AppServer;
  test.beforeAll(async () => {
    server = await startCouplingServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });

  async function open(page: Page): Promise<() => Promise<void>> {
    const console: string[] = [];
    page.on('pageerror', (error) => console.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') console.push(message.text());
    });
    await page.goto(server.url);
    await page.waitForFunction(() => window.s4 !== undefined);
    return async () => expect([...console, ...(await page.evaluate(() => window.s4!.errors))]).toEqual([]);
  }

  test('computes openings like the reference', async ({ page }) => {
    const noErrors = await open(page);
    let seed = 7;
    const random = (from: number, to: number) => {
      seed = (seed * 48271) % 2147483647;
      return from + ((to - from) * seed) / 2147483647;
    };
    const inputs = Array.from({ length: 10_000 }, () => {
      const type = FABRIC_TYPES[Math.floor(random(0, 4.999999))]!;
      return {
        type, thickness: random(0.02, 0.6), strainU: random(0.4, 3), strainV: random(0.4, 3), tileR: random(0, 1),
        tileA: random(0, 1), netSize: random(0.008, 0.2),
      };
    });
    const rows = inputs.flatMap((i) => [
      i.thickness, i.strainU, i.strainV, i.tileR, i.tileA, i.type === 'latex' ? 1 : 0, FINENESS[i.type], i.netSize,
    ]);
    const results = await page.evaluate((data) => window.s4!.openings(data), rows);
    let width = 0;
    let clearance = 0;
    inputs.forEach((i, k) => {
      const half = threadHalfWidth(i.thickness, i.strainU, i.strainV);
      width = Math.max(width, Math.abs(half - results[2 * k]!));
      clearance = Math.max(clearance, Math.abs(
        openingClearance(i.tileR, i.tileA, i.type, i.netSize, half, i.strainU, i.strainV) - results[2 * k + 1]!,
      ));
    });
    await record('parity', { inputs: inputs.length, halfWidth: width, clearance });
    await noErrors();
    expect(width).toBeLessThanOrEqual(0.0001);
    expect(clearance).toBeLessThanOrEqual(0.0001);
  });

  test('G2 closed latex keeps 20,000 particles out under a fast drag', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async ([x, y]) => {
      const s = window.s4!;
      await s.load('knot');
      // A thick rope: 2,000 particles a second.
      s.fabric('latex', { 'pour.radius': 0.038 });
      await s.frames(60);
      s.setBudget(20_000);
      const rest = await s.fabricPositions();
      const farthest = (now: Float32Array) => {
        let most = 0;
        for (let i = 0; i < now.length; i += 4) {
          most = Math.max(most, Math.hypot(now[i]! - rest[i]!, now[i + 1]! - rest[i + 1]!, now[i + 2]! - rest[i + 2]!));
        }
        return most;
      };
      // A grab beside the stream: up by a quarter of a unit, then to and fro along the strand, all at 3 units/s.
      const offset = (seconds: number): [number, number] => {
        const lift = Math.min(0.25, seconds * 3);
        const sway = Math.max(0, seconds - 0.25 / 3);
        const phase = ((sway * 3) / (4 * 0.25) + 0.25) % 1;
        return [0.25 * (1 - 4 * Math.abs(phase - 0.5)), lift];
      };
      const insideShare: number[] = [];
      const pulled: number[] = [];
      let emitted = 0;
      for (let frame = 0; frame < 600; frame++) {
        const [dx, dy] = offset(frame / 60);
        const pour = { id: 1, tool: 'pour' as const, origin: [x, y, 4] as const, direction: [0, 0, -1] as const };
        const grab = {
          id: 2, tool: 'grab' as const, origin: [0.47 + dx, 0.6 + dy, 4] as const, direction: [0, 0, -1] as const,
        };
        const phase = frame === 0 ? 'down' as const : 'move' as const;
        s.step([...(s.count() < 20_000 ? [{ ...pour, phase }] : [{ ...pour, phase: 'up' as const }]), { ...grab, phase }]);
        emitted = s.count();
        if (frame % 4 === 3) await s.settle();
        if (frame % 60 === 59) {
          const now = await s.shares();
          insideShare.push(now.inside / emitted);
          pulled.push(farthest(await s.fabricPositions()));
        }
      }
      const last = await s.shares();
      // What the readback for tools says of the sides: closed latex has nothing on its inner side.
      const contact = await s.contact();
      let inner = 0;
      let outer = 0;
      for (let i = 0; i < contact.length; i += 4) {
        if (contact[i] === -1) inner++;
        if (contact[i] === 1) outer++;
      }
      return {
        inner, outer,
        emitted, live: last.live, finalShare: last.inside / emitted, worstShare: Math.max(...insideShare),
        reachedObject: last.reachedObject / emitted, touched: last.touched / emitted, leastPulled: Math.min(...pulled),
      };
    }, ON_KNOT);
    await record('g2', result);
    await noErrors();
    expect(result.emitted).toBeGreaterThanOrEqual(19_900);
    expect(result.leastPulled, 'the drag moves the fabric').toBeGreaterThanOrEqual(0.15);
    expect(result.touched).toBeGreaterThanOrEqual(0.9);
    expect(result.outer, 'fluid.contact knows the particles on the fabric').toBeGreaterThan(1000);
    expect(result.inner / result.live).toBeLessThanOrEqual(0.001);
    expect(result.finalShare).toBeLessThanOrEqual(0.001);
    expect(result.reachedObject).toBeLessThanOrEqual(0.001);
  });

  test('G3 the wide net lets part of the ink through, the fine one none', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const runs = await page.evaluate(async ([x, y]) => {
      const s = window.s4!;
      await s.load('knot');
      const out: Record<string, { emitted: number; touched: number; reachedObject: number; crossed: number }> = {};
      for (const netSize of [0.085, 0.01]) {
        await s.restart();
        s.fabric('fishnet', { 'fabric.netSize': netSize });
        await s.frames(30);
        await s.pourTotal(x, y, 8000);
        await s.frames(480);
        const now = await s.shares();
        const emitted = s.count();
        out[netSize] = {
          emitted, touched: now.touched / emitted, reachedObject: now.reachedObject / emitted, crossed: now.crossed / emitted,
        };
      }
      return out;
    }, ON_KNOT);
    await record('g3', runs);
    await noErrors();
    expect(runs['0.085']!.touched).toBeGreaterThanOrEqual(0.8);
    expect(runs['0.085']!.reachedObject).toBeGreaterThanOrEqual(0.3);
    expect(runs['0.085']!.reachedObject).toBeLessThanOrEqual(0.9);
    expect(Math.max(runs['0.01']!.reachedObject, runs['0.01']!.crossed)).toBeLessThan(0.01);
  });

  test('fluid reaches the object less the tighter the fabric is', async ({ page }) => {
    test.setTimeout(240_000);
    const noErrors = await open(page);
    const reached = await page.evaluate(async ({ types, at: [x, y] }) => {
      const s = window.s4!;
      await s.load('knot');
      const out: Record<string, number> = {};
      for (const type of types) {
        await s.restart();
        s.fabric(type);
        await s.frames(30);
        await s.pourTotal(x, y, 8000);
        // Counted now: knit lets all of it run off, and then no particle is alive and no slot in use.
        const poured = s.count();
        await s.frames(480);
        out[type] = (await s.shares(poured)).reachedObject / poured;
      }
      return out;
    }, { types: FABRIC_TYPES, at: ON_KNOT });
    await record('order', reached);
    await noErrors();
    const order: FabricType[] = ['fishnet', 'lace', 'knit', 'nylon', 'latex'];
    for (let i = 1; i < order.length; i++) {
      expect(reached[order[i - 1]!]!, `${order[i - 1]} over ${order[i]}`).toBeGreaterThan(reached[order[i]!]!);
    }
    expect(reached.latex).toBeLessThanOrEqual(0.001);
  });

  test('G4 ink resting on a stretched span sags it, and it returns when the ink is gone', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const result = await page.evaluate(async (object) => {
      const s = window.s4!;
      await s.load(object);
      s.fabric('latex');
      await s.frames(180);
      const rest = await s.fabricPositions();
      let top = -9;
      for (let i = 0; i < rest.length; i += 4) if (Math.hypot(rest[i]!, rest[i + 2]!) < 0.15) top = Math.max(top, rest[i + 1]!);
      await s.pourTotal(0, top + 0.45, 5000);
      await s.frames(240);
      const loaded = await s.fabricPositions();
      let sag = 0;
      for (let i = 0; i < rest.length; i += 4) sag = Math.max(sag, rest[i + 1]! - loaded[i + 1]!);
      const now = await s.living();
      let resting = 0;
      for (let i = 0; i < now.count; i++) {
        const [px, py, pz] = [now.position[4 * i]!, now.position[4 * i + 1]!, now.position[4 * i + 2]!];
        if (Math.abs(px) <= 0.4 && Math.abs(pz) <= 0.4 && py > top - 0.25) resting++;
      }
      const shot = s.view([0.5, top + 0.35, 1.5], [0, top - 0.1, 0], 40);
      s.reset('fluid');
      await s.frames(240);
      const after = await s.fabricPositions();
      let residual = 0;
      for (let i = 0; i < rest.length; i += 4) {
        residual = Math.max(residual, Math.hypot(after[i]! - rest[i]!, after[i + 1]! - rest[i + 1]!, after[i + 2]! - rest[i + 2]!));
      }
      return { top, emitted: 5000, resting: resting / 5000, sag, residual, shot };
    }, FRAME);
    const { shot, ...numbers } = result;
    await shoot('sag', shot);
    await record('g4', numbers);
    await noErrors();
    expect(result.resting).toBeGreaterThanOrEqual(0.9);
    expect(result.sag).toBeGreaterThanOrEqual(0.02);
    expect(result.sag).toBeLessThanOrEqual(0.2);
    expect(result.residual).toBeLessThanOrEqual(0.005);
  });

  test('a wet tent takes its ink with it', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const results = await page.evaluate(async ([x, y]) => {
      const s = window.s4!;
      await s.load('knot');
      const out: Record<string, { attached: number; stayed: number; followed: number; pulled: number; slip: number[]; shot: string }> = {};
      for (const type of ['fishnet', 'latex'] as const) {
        await s.restart();
        s.fabric(type);
        await s.frames(30);
        await s.pour(x, y, 60);
        await s.frames(45);
        const before = await s.living();
        const cloth = await s.fabricPositions();
        const from = (particle: Float32Array, p: number, fabric: Float32Array, v: number) =>
          Math.hypot(particle[p]! - fabric[v]!, particle[p + 1]! - fabric[v + 1]!, particle[p + 2]! - fabric[v + 2]!);
        const nearest = (particle: Float32Array, p: number, fabric: Float32Array) => {
          let best = 0;
          let distance = 9;
          for (let v = 0; v < fabric.length; v += 4) {
            const d = from(particle, p, fabric, v);
            if (d < distance) [best, distance] = [v, d];
          }
          return { vertex: best, distance };
        };
        const on: { slot: number; at: number; vertex: number }[] = [];
        for (let i = 0; i < before.count; i++) {
          const p = 4 * i;
          if (Math.abs(before.position[p]! - x) > 0.25 || before.position[p + 1]! < 0.75) continue;
          const found = nearest(before.position, p, cloth);
          if (found.distance < 0.012) on.push({ slot: before.slot[i]!, at: p, vertex: found.vertex });
        }
        const grab = { tool: 'grab' as const, direction: [0, 0, -1] as const, from: 0, to: 999 };
        await s.play([{ ...grab, origin: (seconds) => [x, 0.945 + 0.4 * Math.min(1, seconds / 0.5), 4] }], 34);
        const after = await s.living();
        const moved = await s.fabricPositions();
        const index = new Map([...after.slot].map((slot, i) => [slot, 4 * i]));
        let attached = 0;
        let stayed = 0;
        let followed = 0;
        const slips: number[] = [];
        let pulled = 0;
        for (const { slot, at, vertex } of on) {
          const rise = moved[vertex + 1]! - cloth[vertex + 1]!;
          pulled = Math.max(pulled, rise);
          if (rise < 0.1) continue;
          attached++;
          const p = index.get(slot);
          if (p === undefined) continue;
          const now = nearest(after.position, p, moved);
          if (now.distance >= 0.035) continue;
          stayed++;
          // How far over the cloth it has slid: between the two vertices as they lay before the pull.
          slips.push(from(cloth, now.vertex, cloth, vertex));
          if (after.position[p + 1]! - before.position[at + 1]! > 0.5 * rise) followed++;
        }
        out[type] = { attached, stayed: stayed / attached, followed: followed / attached, pulled,
          slip: [0.05, 0.1, 0.2].map((most) => slips.filter((slip) => slip <= most).length / attached), shot: s.view([0.5, 1.45, 1.7], [-0.15, 1, 0], 40) };
        await s.play([{ ...grab, to: 1, origin: () => [x, 1.345, 4] }], 2);
      }
      return out;
    }, CREST);
    await shoot('wet-tent', results.latex!.shot);
    await shoot('wet-tent-net', results.fishnet!.shot);
    await record('tent', Object.fromEntries(Object.entries(results).map(([type, { shot: _, ...rest }]) => [type, rest])));
    await noErrors();
    for (const [type, result] of Object.entries(results)) {
      expect(result.pulled, `${type} is pulled`).toBeGreaterThanOrEqual(0.3);
      expect(result.attached, `ink on ${type}`).toBeGreaterThan(100);
      expect(result.stayed, `ink still on ${type}`).toBeGreaterThanOrEqual(0.8);
      // Moves with the cloth: ends within 0.1 units of its place on it after a pull of 0.3 or more. Without friction on a
      // moving surface the cloth passes up through the ink and leaves it behind.
      expect(result.slip[1], `ink that moved with ${type}`).toBeGreaterThanOrEqual(0.8);
    }
  });

  test('stays stable through a pour, a pull, a release and a poke, with every fabric on every object', async ({ page }) => {
    test.setTimeout(600_000);
    const noErrors = await open(page);
    const results = await page.evaluate(async (types) => {
      const s = window.s4!;
      const out: Record<string, { live: number; pulled: number; farthest: number; broken: number }> = {};
      for (const object of ['knot', 'sphere', 'vase', 'balloonDog', 'statue'] as const) {
        await s.load(object);
        for (const type of types) {
          await s.restart();
          s.fabric(type);
          await s.frames(30);
          const rest = await s.fabricPositions();
          await s.pour(object === 'knot' ? 0.35 : 0, object === 'knot' ? 1.2 : 1.4, 90);
          await s.frames(30);
          // Grab the front, drag fast to and fro, and let go while it is stretched.
          const at: [number, number] = object === 'knot' ? [0.34, 0.55] : [0.02, 0.1];
          await s.play([{
            tool: 'grab', direction: [0, 0, -1], from: 0, to: 60,
            origin: (seconds) => [at[0] + 0.35 * Math.sin(seconds * 12), at[1] + Math.min(0.4, 3 * seconds), 4],
          }], 61);
          const pulled = await s.fabricPositions();
          await s.frames(30);
          await s.play([{ tool: 'poke', direction: [0, 0, -1], from: 0, to: 30, origin: () => [at[0], at[1], 4] }], 31);
          await s.frames(60);
          const now = await s.fabricPositions();
          const living = await s.living();
          const far = (a: Float32Array) => {
            let most = 0;
            for (let i = 0; i < a.length; i += 4) most = Math.max(most, Math.hypot(a[i]! - rest[i]!, a[i + 1]! - rest[i + 1]!, a[i + 2]! - rest[i + 2]!));
            return most;
          };
          const broken = now.filter((value) => !Number.isFinite(value)).length
            + living.position.filter((value) => !Number.isFinite(value)).length
            + living.velocity.filter((value) => !Number.isFinite(value)).length;
          out[`${object} ${type}`] = { live: living.count, pulled: far(pulled), farthest: far(now), broken };
        }
      }
      return out;
    }, FABRIC_TYPES);
    for (const [name, result] of Object.entries(results)) await record(`stable ${name}`, result);
    await noErrors();
    for (const [name, result] of Object.entries(results)) {
      expect(result.broken, name).toBe(0);
      expect(result.live, name).toBeGreaterThan(0);
      expect(result.farthest, `${name} is home again`).toBeLessThanOrEqual(0.25);
    }
  });

  test('shows ink on the fabrics', async ({ page }) => {
    test.setTimeout(180_000);
    const noErrors = await open(page);
    const shots = await page.evaluate(async ([x, y]) => {
      const s = window.s4!;
      const out: Record<string, string> = {};
      await s.load('knot');
      for (const [type, name] of [['latex', 'on-latex'], ['nylon', 'on-nylon']] as const) {
        await s.restart();
        s.fabric(type);
        await s.frames(30);
        await s.pour(x, y, 150);
        await s.frames(20);
        out[name] = s.view([0.6, 1.3, 1.5], [0.3, 0.4, 0.2], 40);
      }
      // The net on the sphere: its sides are steep all round, so what goes through has somewhere to run.
      await s.load('sphere');
      await s.restart({ 'pour.radius': 0.035 });
      s.fabric('fishnet', { 'pour.radius': 0.035 });
      await s.frames(30);
      await s.pour(0, 1.25, 120);
      await s.frames(45);
      out['through-fishnet'] = s.view([0.2, 1.15, 2], [0, 0.3, 0], 40);
      // A longer pour, so that there is enough ink to run: about 4 s after it ends.
      await s.restart({ 'pour.radius': 0.035 });
      s.fabric('fishnet', { 'pour.radius': 0.035 });
      await s.frames(30);
      await s.pour(0, 1.25, 300);
      await s.frames(240);
      out['fingers-running-down'] = s.view([0.2, 0.9, 2.3], [0, 0.1, 0], 42);
      return out;
    }, ON_KNOT);
    for (const [name, url] of Object.entries(shots)) await shoot(name, url);
    await noErrors();
  });
});
