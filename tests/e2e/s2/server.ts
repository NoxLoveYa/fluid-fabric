// A production build of the S2 bridge and fabric pages, served on a free port from its own temporary folder.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import type { AppServer } from '../../helpers/server';

export async function startBridgeServer(): Promise<AppServer> {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-s2-'));
  const shared = { root, configFile: false, logLevel: 'warn' } as const;
  const input = ['index.html', 'sim.html'].map((page) => join(root, page));
  await build({
    ...shared,
    build: { outDir, emptyOutDir: true, target: 'esnext', chunkSizeWarningLimit: 2000, rollupOptions: { input } },
  });
  const server = await preview({ ...shared, build: { outDir }, preview: { port: 0, host: '127.0.0.1' } });
  const address = server.httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('preview server has no port');
  return {
    url: `http://127.0.0.1:${address.port}/`,
    async close() {
      await server.close();
      await rm(outDir, { recursive: true, force: true });
    },
  };
}
