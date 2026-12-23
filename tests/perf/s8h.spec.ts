// Part S8h: how long the production build takes from navigation to its first drawn frame. Cold is a browser profile that
// has never seen the app, warm is the second opening with the same profile. The cache of the graphics driver stays.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { collectErrors } from '../helpers/errors';
import { startProductionServer, type AppServer } from '../helpers/server';

const ROUNDS = 6;
/** ARCHITECTURE and WORKPLAN F7: the first pour is possible within this time. */
const LIMIT_MS = 5000;
const SCENES = { high: '?tier=high', medium: '?tier=medium', webgl2: '?backend=webgl2' };

let server: AppServer;
test.beforeAll(async () => {
  server = await startProductionServer();
});
test.afterAll(async () => {
  await server?.close();
});

/** Milliseconds from navigation until the GPU has drawn the first frame on the page. */
async function open(profile: string, url: string): Promise<number> {
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, args: ['--enable-unsafe-webgpu'], viewport: { width: 1280, height: 720 },
  });
  try {
    const page = await context.newPage();
    const errors = collectErrors(page);
    await page.addInitScript(() => {
      const done = (wait: () => unknown) => {
        if (window.__opened !== undefined) return;
        window.__opened = null;
        // After the frame that is being drawn has been submitted.
        queueMicrotask(async () => {
          await wait();
          window.__opened = performance.now();
        });
      };
      if (window.GPUCanvasContext) {
        let device: GPUDevice;
        const { configure, getCurrentTexture } = GPUCanvasContext.prototype;
        GPUCanvasContext.prototype.configure = function (configuration) {
          device = configuration.device;
          configure.call(this, configuration);
        };
        GPUCanvasContext.prototype.getCurrentTexture = function () {
          done(() => device.queue.onSubmittedWorkDone());
          return getCurrentTexture.call(this);
        };
      }
      const gl = WebGL2RenderingContext.prototype as unknown as Record<string, (...parameters: unknown[]) => void>;
      for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
        const draw = gl[name]!;
        gl[name] = function (this: WebGL2RenderingContext, ...parameters) {
          // The scene is drawn once the loading message is gone.
          if (window.__opened === undefined && document.documentElement.dataset.ready !== undefined
            && (this.canvas as HTMLCanvasElement).isConnected
            && this.getParameter(this.DRAW_FRAMEBUFFER_BINDING) === null) done(() => this.finish());
          draw.apply(this, parameters);
        };
      }
    });
    await page.goto(url);
    await page.waitForFunction(() => typeof window.__opened === 'number', null, { timeout: 60_000 });
    const opened = await page.evaluate(() => window.__opened!);
    // Lets the browser write its shader cache before the profile is used again.
    await page.waitForTimeout(1500);
    expect(errors).toEqual([]);
    return opened;
  } finally {
    await context.close();
  }
}

declare global {
  interface Window {
    __opened?: number | null;
  }
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round((sorted[(sorted.length - 1) >> 1]! + sorted[sorted.length >> 1]!) / 2);
};

for (const [scene, query] of Object.entries(SCENES)) {
  test(`${scene} draws its first frame within the limit`, async () => {
    const [cold, warm]: [number[], number[]] = [[], []];
    for (let round = 0; round < ROUNDS; round++) {
      const profile = await mkdtemp(join(tmpdir(), 'fluid-fabric-profile-'));
      try {
        cold.push(await open(profile, server.url + query));
        warm.push(await open(profile, server.url + query));
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      }
    }
    console.log(`${scene} first frame, median of ${ROUNDS}: cold ${median(cold)} ms (${cold.map(Math.round).join(' ')}), `
      + `warm ${median(warm)} ms (${warm.map(Math.round).join(' ')})`);
    expect(median(cold), 'cold').toBeLessThanOrEqual(LIMIT_MS);
    expect(median(warm), 'warm').toBeLessThan(median(cold));
  });
}
