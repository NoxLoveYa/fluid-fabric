/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

/** The licences of the app and of its typeface go into every build, under the names that the settings panel links to. */
const licenceTexts: Plugin = {
  name: 'licence-texts',
  apply: 'build',
  generateBundle() {
    for (const [fileName, path] of [['LICENSE.txt', 'LICENSE'], ['OFL.txt', 'src/ui/fonts/OFL.txt']] as const) {
      this.emitFile({ type: 'asset', fileName, source: readFileSync(new URL(path, import.meta.url)) });
    }
  },
};

export default defineConfig({
  root,
  plugins: [licenceTexts],
  // Relative, so that the built app also runs in a sub-folder of a site.
  base: './',
  // The licences of the bundled libraries have to go with every copy of the app. Vite leaves out what only workers use,
  // which public/third-party.txt lists.
  build: { target: 'esnext', license: { fileName: 'licences.md' } },
  // Module workers, so that the upload worker can load the loader of a format only when it is needed.
  worker: { format: 'es' },
  // The *.spec.ts files belong to Playwright.
  // Simulated scenes take several times longer on a busy machine.
  test: { include: ['tests/unit/**/*.test.ts'], testTimeout: 30_000 },
});
