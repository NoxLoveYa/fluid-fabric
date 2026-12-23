// Takes the pictures of the presets for the library from the app itself, with the real simulation, while each look is poured.
// Run it after a preset or the drawing of a layer has changed: node scripts/look-pictures.mjs [id ...]
// It needs a graphics card. It opens a server and a browser of its own.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const FOLDER = `${root}src/ui/library/pictures/`;
const [WIDTH, HEIGHT] = [320, 240];
const MOST_BYTES = 12_000;
/** The path of the pour for each object, in shares of the picture. It ends while the stream still falls. */
const POURS = {
  knot: [[0.45, 0.22], [0.62, 0.28], [0.55, 0.27]],
  sphere: [[0.38, 0.27], [0.6, 0.24], [0.5, 0.26]],
  vase: [[0.44, 0.36], [0.55, 0.36], [0.5, 0.38]],
  balloonDog: [[0.42, 0.42], [0.6, 0.44], [0.52, 0.43]],
  statue: [[0.45, 0.25], [0.54, 0.25], [0.5, 0.28]],
};
const FRAMES = 105;

const wanted = process.argv.slice(2);
const server = await createServer({ root, logLevel: 'warn', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
await server.listen();
const { PRESETS } = await server.ssrLoadModule('/src/app/presets.ts');
const { defaultSettings } = await server.ssrLoadModule('/src/contracts/settings.ts');
const browser = await chromium.launch({ channel: 'chromium', headless: true });
try {
  await mkdir(FOLDER, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 }, deviceScaleFactor: 1 });
  await page.goto(`${server.resolvedUrls.local[0]}?test=1&tier=high`);
  await page.waitForFunction(() => window.__fluidFabric, null, { timeout: 180_000, polling: 100 });
  for (const { id, patch } of PRESETS.filter((preset) => wanted.length === 0 || wanted.includes(preset.id))) {
    const { data, quality, errors } = await page.evaluate(async ({ patch, path, frames, size, most }) => {
      const app = window.__fluidFabric;
      await app.ready;
      app.patchSettings({ ...patch, 'post.grain': 0 });
      app.simulation.dispatch({ type: 'reset', scope: 'all' });
      app.setCamera([0.7, 0.9, 2.9], [0, 0, 0]);
      await app.advance(40);
      const at = (share) => {
        const place = Math.min(share, 0.9999) * (path.length - 1);
        const [from, to] = [path[Math.floor(place)], path[Math.floor(place) + 1]];
        return { x: from[0] + (to[0] - from[0]) * (place % 1), y: from[1] + (to[1] - from[1]) * (place % 1) };
      };
      app.setTool('pour');
      app.pointer({ phase: 'down', ...at(0) });
      for (let i = 1; i <= frames; i++) {
        app.pointer({ phase: 'move', ...at(i / frames) });
        await app.advance(1);
      }
      // This tool has no ring.
      app.setTool('orbit');
      await app.advance(1);
      const image = new Image();
      image.src = await app.capture();
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: size[0], height: size[1] });
      const brush = canvas.getContext('2d');
      brush.imageSmoothingQuality = 'high';
      brush.drawImage(image, 0, 0, ...size);
      for (let quality = 0.9; ; quality -= 0.04) {
        const data = canvas.toDataURL('image/webp', quality).split(',')[1];
        if (data.length * 0.75 <= most || quality < 0.2) return { data, quality, errors: [...app.errors] };
      }
    }, { patch: { ...defaultSettings(), ...patch }, path: POURS[patch['object.kind']], frames: FRAMES, size: [WIDTH, HEIGHT], most: MOST_BYTES });
    if (errors.length > 0) throw new Error(`${id}: ${errors[0]}`);
    const bytes = Buffer.from(data, 'base64');
    await writeFile(`${FOLDER}${id}.webp`, bytes);
    console.log(`${id}: ${bytes.length} bytes at quality ${quality.toFixed(2)}`);
  }
} finally {
  await browser.close();
  await server.close();
}
