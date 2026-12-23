/// <reference types="vitest/config" />
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
// The app page does not exist until C0, so only the pages that are there are built.
const pages = ['index.html', 'proto/index.html'].map((page) => resolve(root, page)).filter((page) => existsSync(page));

export default defineConfig({
  root,
  build: { rollupOptions: { input: pages }, target: 'esnext' },
  // The *.spec.ts files belong to Playwright.
  test: { include: ['tests/unit/**/*.test.ts'] },
});
