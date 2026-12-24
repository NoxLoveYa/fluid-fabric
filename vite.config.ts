/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  // Relative, so that the built app also runs in a sub-folder of a site.
  base: './',
  build: { target: 'esnext' },
  // Module workers, so that the upload worker can load the loader of a format only when it is needed.
  worker: { format: 'es' },
  // The *.spec.ts files belong to Playwright.
  // Simulated scenes take several times longer on a busy machine.
  test: { include: ['tests/unit/**/*.test.ts'], testTimeout: 30_000 },
});
