// What the gate checks share: the server, the prototype hook and the record of the results.

import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { SceneConfig } from '../../proto/config';
import type { ScriptName } from '../../proto/script';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

export const ALIVE = 64;
export const REACHED_OBJECT = 128;
export const CROSSED = 256;
export const NEAR_FABRIC = 512;
export const TOUCHED_FABRIC = 1024;

let server: AppServer;

/** Starts the built app for the spec file that calls this. */
export function useServer(): void {
  test.beforeAll(async () => {
    server = await startProductionServer();
  });
  test.afterAll(async () => {
    await server?.close();
  });
}

/** Writes measurements into a JSON file, one entry per gate. `append` keeps every run of a timing gate. */
export function recorder(file: string) {
  return async (gate: string, values: object, append = false): Promise<void> => {
    const all = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
    // Timing gates keep every run, because the load of the machine differs from run to run.
    all[gate] = append ? { runs: [...(all[gate]?.runs ?? []), values] } : values;
    await writeFile(file, `${JSON.stringify(all, null, 2)}\n`);
  };
}

export type Record_ = ReturnType<typeof recorder>;

/** Opens the prototype; the returned function asserts that nothing reported an error. */
export async function open(page: Page): Promise<{ adapter: string; noErrors: () => Promise<void> }> {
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

export const setup = (page: Page, config: SceneConfig) => page.evaluate((c) => window.__proto!.setup(c), config);
export const advance = (page: Page, frames: number) => page.evaluate((n) => window.__proto!.advance(n), frames);
export const play = (page: Page, name: ScriptName, limit?: number) =>
  page.evaluate(([n, l]) => window.__proto!.script(n, l ?? undefined), [name, limit ?? null] as const);

export async function fabric(page: Page): Promise<Float32Array> {
  return new Float32Array(await page.evaluate(async () => Array.from(await window.__proto!.fabric())));
}

/** All used slots: flags and last position of each, and the positions of the living ones. */
export async function particles(page: Page): Promise<{ flags: number[]; position: number[]; alive: Float32Array }> {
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

/** Springs in use, counted in the page: the buffer is too large to hand over. */
export const springCount = (page: Page) =>
  page.evaluate(async () => {
    const words = await window.__proto!.springs();
    let used = 0;
    for (let i = 0; i < words.length; i += 2) if (words[i] !== 0) used++;
    return used;
  });

export const neighbourUse = (page: Page) => page.evaluate(() => window.__proto!.neighbourUse());
export const share = (flags: number[], bit: number, total: number) => flags.filter((f) => f & bit).length / total;
export const count = (flags: number[], bits: number) => flags.filter((f) => (f & bits) === bits).length;

/** Load of the graphics card in percent, from all processes. */
export const gpuLoad = () =>
  Number(execFileSync('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).split('\n')[0]);

/** Largest distance of a vertex between two states of the fabric. */
export function farthest(a: Float32Array, b: Float32Array): number {
  let most = 0;
  for (let i = 0; i < a.length; i += 4) most = Math.max(most, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!));
  return most;
}
