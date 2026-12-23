/// <reference types="vitest/config" />
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
// The app, and the prototype that the timing checks use.
const pages = ['index.html', 'proto/index.html'].map((page) => resolve(root, page));

export default defineConfig({
  root,
  build: { rollupOptions: { input: pages }, target: 'esnext' },
  // The *.spec.ts files belong to Playwright.
  // Simulated scenes take several times longer on a busy machine.
  test: { include: ['tests/unit/**/*.test.ts'], testTimeout: 30_000 },
});
