// How the simulation feels, in the whole app: scripted with advance() in simulated time.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const SHOTS = fileURLToPath(new URL('../../artifacts/shots/s8/', import.meta.url));

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

async function open(page: Page): Promise<() => void> {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?test=1&tier=high`);
  await page.waitForFunction(() => window.__fluidFabric !== undefined);
  await page.evaluate(async () => {
    await window.__fluidFabric!.ready;
    await window.__fluidFabric!.advance(120);
  });
  return () => expect(errors).toEqual([]);
}

test('a rip leaves a hole on the side that faces the camera, and the rest of the net goes home', async ({ page }) => {
  const noErrors = await open(page);
  const found = await page.evaluate(async () => {
    const app = window.__fluidFabric!;
    const before = await app.simulation.readback('fabric.position');
    const at = async (phase: 'down' | 'move' | 'up', x: number, y: number) => {
      app.setTool('grab');
      app.pointer({ phase, x: x / 1280, y: y / 720 });
      await app.advance(phase === 'move' ? 1 : 10);
    };
    // A pull of 1.5 s on the front of the top strand, up and to the right.
    await at('down', 690, 265);
    for (let i = 1; i <= 90; i++) await at('move', 690 + (530 * i) / 90, 265 - (225 * i) / 90);
    await app.advance(45);
    await at('up', 1220, 40);
    await app.advance(180);
    const [position, normal] = [await app.simulation.readback('fabric.position'), await app.simulation.readback('fabric.normal')];
    const eye = [0.7, 0.9, 2.9];
    let torn = 0, facing = 0, moved = 0;
    for (let r = 0; r < normal.length; r += 4) {
      // The fourth number of a normal is the damage: 1 next to a broken thread.
      if (normal[r + 3]! > 0.99) {
        torn++;
        if (normal[r]! * eye[0]! + normal[r + 1]! * eye[1]! + normal[r + 2]! * eye[2]! > 0) facing++;
      } else if (Math.hypot(position[r]! - before[r]!, position[r + 1]! - before[r + 1]!, position[r + 2]! - before[r + 2]!) > 0.05) {
        moved++;
      }
    }
    return { torn, facing: facing / Math.max(1, torn), moved: moved / (normal.length / 4) };
  });
  console.log('rip', JSON.stringify(found));
  expect(found.torn, 'vertices next to a broken thread').toBeGreaterThan(20);
  expect(found.facing, 'share of them on the side of the camera').toBeGreaterThan(0.5);
  expect(found.moved, 'share of the whole cloth that did not go home').toBeLessThan(0.03);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}rip-released.png` });
  noErrors();
});

test('a pull rips the net from a camera on the other side too', async ({ page }) => {
  const noErrors = await open(page);
  const torn = await page.evaluate(async () => {
    const app = window.__fluidFabric!;
    app.setCamera([-0.7, 0.9, -2.9], [0, 0, 0]);
    await app.advance(30);
    app.setTool('grab');
    app.pointer({ phase: 'down', x: 690 / 1280, y: 265 / 720 });
    await app.advance(10);
    for (let i = 1; i <= 90; i++) {
      app.pointer({ phase: 'move', x: (690 + (530 * i) / 90) / 1280, y: (265 - (225 * i) / 90) / 720 });
      await app.advance(1);
    }
    app.pointer({ phase: 'up', x: 1220 / 1280, y: 40 / 720 });
    await app.advance(90);
    const normal = await app.simulation.readback('fabric.normal');
    let count = 0;
    for (let r = 3; r < normal.length; r += 4) if (normal[r]! > 0.99) count++;
    return count;
  });
  expect(torn, 'vertices next to a broken thread').toBeGreaterThan(40);
  noErrors();
});

/** Particles of the fluid within 0.03 of a vertex of the cloth. */
const onCloth = (page: Page) => page.evaluate(async () => {
  const sim = window.__fluidFabric!.simulation;
  const [particle, cloth] = [await sim.readback('fluid.position'), await sim.readback('fabric.position')];
  const size = 0.03;
  const cell = (x: number, y: number, z: number) => `${Math.floor(x / size)},${Math.floor(y / size)},${Math.floor(z / size)}`;
  const vertices = new Map<string, number[]>();
  for (let v = 0; v < cloth.length; v += 4) {
    const key = cell(cloth[v]!, cloth[v + 1]!, cloth[v + 2]!);
    if (!vertices.has(key)) vertices.set(key, []);
    vertices.get(key)!.push(v);
  }
  let count = 0;
  for (let p = 0; p < particle.length; p += 4) {
    // The fourth number of a particle is its radius: 0 for a free slot.
    if (particle[p + 3]! <= 0) continue;
    const [x, y, z] = [particle[p]!, particle[p + 1]!, particle[p + 2]!];
    let near = false;
    for (let dx = -size; dx <= size && !near; dx += size) {
      for (let dy = -size; dy <= size && !near; dy += size) {
        for (let dz = -size; dz <= size && !near; dz += size) {
          near = (vertices.get(cell(x + dx, y + dy, z + dz)) ?? [])
            .some((v) => Math.hypot(cloth[v]! - x, cloth[v + 1]! - y, cloth[v + 2]! - z) < size);
        }
      }
    }
    if (near) count++;
  }
  return count;
});

// Where this pour lands the knot is steep.
test('a pour of jelly lands as a lump, not as beads, and stays up on the knot', async ({ page }) => {
  const noErrors = await open(page);
  const lump = await page.evaluate(async () => {
    const app = window.__fluidFabric!;
    app.patchSettings({ 'pour.fluid': 'jelly' });
    app.setTool('pour');
    app.pointer({ phase: 'down', x: 690 / 1280, y: 215 / 720 });
    await app.advance(60);
    app.pointer({ phase: 'up', x: 690 / 1280, y: 215 / 720 });
    let poured = 0;
    const start = await app.simulation.readback('fluid.position');
    for (let p = 3; p < start.length; p += 4) if (start[p]! > 0) poured++;
    await app.advance(180);
    const particle = await app.simulation.readback('fluid.position');
    // The fourth number of a particle is its radius: 0 for a free slot.
    const live: number[][] = [];
    for (let p = 0; p < particle.length; p += 4) {
      if (particle[p + 3]! > 0) live.push([particle[p]!, particle[p + 1]!, particle[p + 2]!]);
    }
    // Particles closer than 0.022 belong to one group.
    const left = new Set(live);
    let largest: number[][] = [];
    let beads = 0;
    while (left.size > 0) {
      const group = [left.values().next().value!];
      left.delete(group[0]!);
      for (let i = 0; i < group.length; i++) {
        for (const other of left) {
          if (Math.hypot(...other.map((v, a) => v - group[i]![a]!)) >= 0.022) continue;
          left.delete(other);
          group.push(other);
        }
      }
      if (group.length > largest.length) largest = group;
      if (group.length < 30) beads += group.length;
    }
    return {
      poured,
      up: live.filter((p) => p[1]! > 0.35).length / Math.max(1, poured),
      live: live.length,
      largest: largest.length,
      beads: beads / Math.max(1, live.length),
      height: largest.reduce((sum, p) => sum + p[1]!, 0) / Math.max(1, largest.length),
    };
  });
  console.log('jelly', JSON.stringify(lump));
  expect(lump.poured, 'particles of the pour').toBeGreaterThan(1000);
  expect(lump.up, 'share of the pour still on the upper strand after 4 s').toBeGreaterThan(0.85);
  expect(lump.largest, 'particles of the largest lump').toBeGreaterThan(900);
  expect(lump.beads, 'share of them on their own or in small beads').toBeLessThan(0.03);
  expect(lump.height, 'height of the lump, on the upper strand').toBeGreaterThan(0.35);
  noErrors();
});

test('jelly quivers after a pull and after a poke, and then rests', async ({ page }) => {
  const noErrors = await open(page);
  const found = await page.evaluate(async () => {
    const app = window.__fluidFabric!;
    app.patchSettings({ 'pour.fluid': 'jelly' });
    const act = async (tool: 'pour' | 'grab' | 'poke', phase: 'down' | 'move' | 'up', x: number, y: number, frames: number) => {
      app.setTool(tool);
      app.pointer({ phase, x: x / 1280, y: y / 720 });
      await app.advance(frames);
    };
    // Frame by frame: the middle of what is drawn of the lump, and of its quarter that sticks out farthest.
    const record = async (frames: number) => {
      const trace: { middle: number[]; outer: number[] }[] = [];
      for (let f = 0; f < frames; f++) {
        await app.advance(1);
        const particle = await app.simulation.readback('fluid.position');
        const live: number[][] = [];
        for (let p = 0; p < particle.length; p += 4) {
          if (particle[p + 3]! > 0 && particle[p + 1]! > 0.3) live.push([particle[p]!, particle[p + 1]!, particle[p + 2]!]);
        }
        const out = (p: number[]) => 0.2 * p[0]! + 0.75 * p[1]! + 0.63 * p[2]!;
        const mean = (list: number[][]) => [0, 1, 2].map((a) => list.reduce((sum, p) => sum + p[a]!, 0) / Math.max(1, list.length));
        live.sort((a, b) => out(b) - out(a));
        trace.push({ middle: mean(live), outer: mean(live.slice(0, live.length >> 2)) });
      }
      return trace;
    };
    // Along the direction in which it starts off from where it comes to rest.
    const swing = (points: number[][], from: number) => {
      const rest = [0, 1, 2].map((a) => points.slice(-10).reduce((sum, p) => sum + p[a]!, 0) / 10);
      const offsets = points.map((p) => p.map((v, a) => v - rest[a]!));
      const start = offsets[from]!;
      const length = Math.hypot(...start) || 1;
      return offsets.map((o) => o.reduce((sum, v, a) => sum + (v * start[a]!) / length, 0));
    };
    const travel = (points: number[][]) => Math.max(...points.slice(-20).map((p) => Math.hypot(...p.map((v, a) => v - points.at(-1)![a]!))));

    await act('pour', 'down', 690, 215, 60);
    await act('pour', 'up', 690, 215, 180);
    await act('grab', 'down', 765, 232, 4);
    for (let i = 1; i <= 8; i++) await act('grab', 'move', 765 + 12 * i, 232 - 7 * i, 1);
    await app.advance(20);
    app.pointer({ phase: 'up', x: 861 / 1280, y: 176 / 720 });
    const pulled = await record(120);
    await act('poke', 'down', 690, 225, 20);
    app.pointer({ phase: 'up', x: 690 / 1280, y: 225 / 720 });
    const poked = await record(120);

    // The turns of the swing after the pull: 3 mm or more one way, then 3 mm back.
    const middle = swing(pulled.map((t) => t.middle), 0);
    const turns: number[] = [];
    let way = -1;
    let far = middle[0]!;
    for (const value of middle) {
      if ((value - far) * way > 0) far = value;
      else if (Math.abs(value - far) > 0.003) {
        turns.push(far);
        way = -way;
        far = value;
      }
    }
    const outer = swing(poked.map((t) => t.outer), 3).slice(0, 60);
    return {
      turns: turns.length,
      amplitude: Math.max(0, ...turns.slice(1).map((value, i) => Math.abs(value - turns[i]!))),
      dent: Math.max(...outer) - Math.min(...outer),
      pullTravel: travel(pulled.map((t) => t.middle)),
      pokeTravel: travel(poked.map((t) => t.outer)),
    };
  });
  console.log('wobble', JSON.stringify(found));
  expect(found.turns, 'turns of the lump after a pull').toBeGreaterThanOrEqual(3);
  expect(found.amplitude, 'largest swing between two turns').toBeGreaterThan(0.008);
  expect(found.dent, 'how far the outer side moves after a poke').toBeGreaterThan(0.008);
  expect(found.pullTravel, 'movement in the last 20 frames after the pull').toBeLessThan(0.004);
  expect(found.pokeTravel, 'movement in the last 20 frames after the poke').toBeLessThan(0.004);
  noErrors();
});

test('a flick of the wet net keeps its ink', async ({ page }) => {
  const noErrors = await open(page);
  const at = (tool: 'pour' | 'grab', phase: 'down' | 'move' | 'up', x: number, y: number, frames: number) =>
    page.evaluate(async ({ tool, phase, x, y, frames }) => {
      const app = window.__fluidFabric!;
      app.setTool(tool);
      app.pointer({ phase, x: x / 1280, y: y / 720 });
      await app.advance(frames);
    }, { tool, phase, x, y, frames });
  await at('pour', 'down', 690, 215, 150);
  await at('pour', 'up', 690, 215, 120);
  const before = await onCloth(page);
  await at('grab', 'down', 690, 262, 6);
  for (let i = 1; i <= 10; i++) await at('grab', 'move', 690 + (390 * i) / 10, 262 - (172 * i) / 10, 1);
  await page.evaluate(() => window.__fluidFabric!.advance(24));
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}pulled-ink.png` });
  await at('grab', 'up', 1080, 90, 90);
  const after = await onCloth(page);
  console.log('flick', before, after);
  expect(before, 'ink on the cloth before the flick').toBeGreaterThan(1500);
  expect(after / before, 'share of it that is still there after').toBeGreaterThan(0.97);
  noErrors();
});
