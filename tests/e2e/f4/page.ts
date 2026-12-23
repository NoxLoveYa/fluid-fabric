// What the checks of part F4 share: the server of the test page and the pictures.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { build, preview } from 'vite';
import type { TestServer } from '../f3/page';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SHOTS = join(ROOT, 'artifacts/shots/f4');
const HARNESS = 'tests/e2e/f4/harness.html';

export async function startServer(): Promise<TestServer> {
  const outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-f4-'));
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

export async function shoot(page: Page, name: string): Promise<void> {
  const data = await page.evaluate(() => window.__fluidFabric!.capture());
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `${name}.png`), Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
}
