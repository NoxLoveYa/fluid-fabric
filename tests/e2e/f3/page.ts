// What the checks of part F3 share: the server of the test page, and the ways to drive the page.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { build, preview } from 'vite';
import type { SettingsPatch, TierId } from '../../../src/contracts/settings';
import { collectErrors } from '../../helpers/errors';
import type { SceneName } from './harness';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SHOTS = join(ROOT, 'artifacts/shots/f3');
const HARNESS = 'tests/e2e/f3/harness.html';

export interface TestServer {
  readonly url: string;
  close(): Promise<void>;
}

export async function startServer(): Promise<TestServer> {
  const outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-f3-'));
  await build({
    root: ROOT, configFile: false, logLevel: 'error',
    build: { outDir, emptyOutDir: true, target: 'esnext', rollupOptions: { input: join(ROOT, HARNESS) } },
  });
  const server = await preview({ root: ROOT, configFile: false, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1' } });
  const address = server.httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('preview server has no port');
  return {
    url: `http://127.0.0.1:${address.port}/${HARNESS}`,
    async close() {
      await server.close();
      await rm(outDir, { recursive: true, force: true });
    },
  };
}

export type Backend = 'webgpu' | 'webgl2';
export type Place = readonly [number, number, number];

/** `real` takes the fabric from the real simulation at this tier. Without it, the stub makes a coarse one. */
export async function open(page: Page, server: TestServer, backend: Backend, real?: TierId) {
  const errors = collectErrors(page);
  await page.goto(`${server.url}?backend=${backend}${real ? `&sim=real&tier=${real}` : ''}`);
  await page.waitForFunction(() => window.fluidChecks !== undefined);
  const adapter = await page.evaluate(() => ({ ...window.__fluidFabric!.adapter, backend: window.__fluidFabric!.backend }));
  expect(adapter.backend).toBe(backend);
  if (backend === 'webgpu') expect(adapter.isFallback, 'software adapter').toBe(false);
  return {
    adapter,
    async noErrors() {
      expect([...errors, ...(await page.evaluate(() => window.__fluidFabric!.errors))]).toEqual([]);
    },
  };
}

export const patch = (page: Page, settings: SettingsPatch) => page.evaluate((s) => window.__fluidFabric!.patchSettings(s), settings);
export const advance = (page: Page, frames: number) => page.evaluate((count) => window.__fluidFabric!.advance(count), frames);
export const look = (page: Page, position: Place, target: Place) =>
  page.evaluate(([p, t]) => window.__fluidFabric!.setCamera(p!, t!), [position, target] as const);
export const show = (page: Page, scene: SceneName, fluid = 0, tier: TierId = 'high') =>
  page.evaluate(([s, f, t]) => window.fluidChecks!.show(s, f, t), [scene, fluid, tier] as const);

export async function shoot(page: Page, name: string): Promise<void> {
  const data = await page.evaluate(() => window.__fluidFabric!.capture());
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `${name}.png`), Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
}
