// What the checks of part F8 share: pictures in full HD, and copies of them outside of the repository.

import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type { UiTool } from '../../../src/contracts/testHook';

const SHOTS = fileURLToPath(new URL('../../../artifacts/shots/f8/', import.meta.url));
const COPIES = join(tmpdir(), 'opencode', 'fluid-fabric', 'f8');

/** `data` is a data URL, or nothing for the picture on the canvas. */
export async function save(page: Page, name: string, data?: string): Promise<void> {
  const url = data ?? (await page.evaluate(() => window.__fluidFabric!.capture()));
  await Promise.all([mkdir(SHOTS, { recursive: true }), mkdir(COPIES, { recursive: true })]);
  await writeFile(join(SHOTS, `${name}.png`), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  await copyFile(join(SHOTS, `${name}.png`), join(COPIES, `${name}.png`));
}

/** Moves the pointer along the points. It stays down when `hold` is set. */
export async function drag(page: Page, tool: UiTool, points: readonly (readonly [number, number])[], frames = 30, hold = false): Promise<void> {
  await page.evaluate(async ({ tool, points, frames, hold }) => {
    const hook = window.__fluidFabric!;
    hook.setTool(tool);
    for (let i = 0; i <= frames; i++) {
      const along = (i / frames) * (points.length - 1);
      const k = Math.min(points.length - 2, Math.floor(along));
      const [[ax, ay], [bx, by]] = [points[k]!, points[k + 1]!];
      hook.pointer({ phase: i === 0 ? 'down' : i === frames && !hold ? 'up' : 'move', x: ax + (bx - ax) * (along - k), y: ay + (by - ay) * (along - k) });
      await hook.advance(1);
    }
    await hook.advance(20);
  }, { tool, points, frames, hold });
}
