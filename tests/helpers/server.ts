import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

export interface AppServer {
  /** Base URL with a trailing slash. */
  readonly url: string;
  close(): Promise<void>;
}

/**
 * Makes a production build in its own temporary folder and serves it on a free port, under `base`. The build holds the app
 * and the prototype that the timing checks use.
 */
export async function startProductionServer(base = '/'): Promise<AppServer> {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), 'fluid-fabric-build-'));
  const input = ['index.html', 'proto/index.html'].map((page) => resolve(root, page));
  await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true, rollupOptions: { input } } });
  // `preview.base` is not the build's: the build stays relative, and only the address has the folder.
  const server = await preview({ root, base, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1' } });
  const address = server.httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('preview server has no port');
  return {
    url: `http://127.0.0.1:${address.port}${base}`,
    async close() {
      await server.close();
      await rm(outDir, { recursive: true, force: true });
    },
  };
}
