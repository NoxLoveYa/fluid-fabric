import { expect, test, type Page } from '@playwright/test';
import { FLUID_IDS } from '../../src/contracts/settings';
import { advance, look, open, patch, shoot, show, startServer, type Backend, type Place, type TestServer } from './f3/page';

let server: TestServer;
test.beforeAll(async () => {
  server = await startServer();
});
test.afterAll(() => server?.close());

/** The top of the object, where the fluid lands. */
const POUR: readonly [Place, Place] = [[0.12, 1.12, 1.05], [-0.16, 0.8, 0]];
/** Beside the object, with only the backdrop behind the middle of the picture. */
const BESIDE: readonly [Place, Place] = [[1.6, 0, 2.35], [1.6, 0, 1.2]];
const [INK, WATER, GLUE, JELLY] = [0, 1, 2, 3];
const BACKENDS: readonly Backend[] = ['webgpu', 'webgl2'];
/** The fallback has fewer and larger particles. */
const tierOf = (backend: Backend) => (backend === 'webgpu' ? 'high' : 'lite');

/**
 * Compares the scene with the same one without fluid. `rows` holds for each row of the picture how many pixels the fluid
 * changed in the middle third.
 */
const changedRows = (page: Page) => page.evaluate(async () => {
  const now = await window.fluidChecks!.pixels();
  const { width, height, data } = now;
  const before = window.emptyPicture!;
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = Math.floor(width / 3); x < (width * 2) / 3; x++) {
      const i = (y * width + x) * 4;
      if (Math.abs(data[i]! - before[i]!) + Math.abs(data[i + 1]! - before[i + 1]!) + Math.abs(data[i + 2]! - before[i + 2]!) > 60) count++;
    }
    rows.push(count);
  }
  return rows;
});
declare global {
  interface Window {
    emptyPicture?: Uint8ClampedArray;
  }
}
/** Keeps the picture without fluid from this place. */
async function rememberEmpty(page: Page): Promise<void> {
  await show(page, 'none');
  await advance(page, 2);
  await page.evaluate(async () => {
    window.emptyPicture = (await window.fluidChecks!.pixels()).data;
  });
}

for (const backend of BACKENDS) {
  test.describe(backend, () => {
    for (const fluid of [INK, GLUE] as const) {
      test(`G5: a rope of ${FLUID_IDS[fluid]} has an even width and no gap`, async ({ page }) => {
        test.setTimeout(120_000);
        const { noErrors } = await open(page, server, backend);
        // White glue in front of a dark backdrop, so that the outline can be measured.
        await patch(page, { [`fluid.${FLUID_IDS[fluid]}.color`]: '#2a0a8c' });
        await look(page, ...BESIDE);
        await rememberEmpty(page);
        await show(page, 'rope', fluid, tierOf(backend));
        await advance(page, 2);
        let worst = 0;
        let thinnest = Infinity;
        for (let frame = 0; frame < 60; frame++) {
          await advance(page, 1);
          const rows = await changedRows(page);
          const middle = rows.slice(Math.floor(rows.length * 0.2), Math.floor(rows.length * 0.8));
          const mean = middle.reduce((a, b) => a + b, 0) / middle.length;
          const deviation = Math.sqrt(middle.reduce((sum, width) => sum + (width - mean) ** 2, 0) / middle.length);
          worst = Math.max(worst, deviation / mean);
          thinnest = Math.min(thinnest, ...middle);
        }
        console.log(`G5 ${backend} ${FLUID_IDS[fluid]}: std/mean at most ${(worst * 100).toFixed(1)} % (limit 15 %), thinnest place ${thinnest} px`);
        await noErrors();
        expect(thinnest).toBeGreaterThan(0);
        expect(worst).toBeLessThanOrEqual(0.15);
      });
    }

    test('a strand 0.1 in front of another keeps a sharp edge', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      // The front strand is black and the one behind it white, so that every mixed pixel shows.
      await patch(page, { 'fluid.ink.color': '#000000', 'fluid.ink.transparency': 0, 'fluid.glue.transparency': 0, 'fluid.glue.color': '#ffffff' });
      await look(page, ...BESIDE);
      await show(page, 'crossed', INK, tierOf(backend));
      await advance(page, 3);
      if (backend === 'webgpu') await shoot(page, 'crossed');
      const widths = await page.evaluate(async () => {
        const { width, height, data } = await window.fluidChecks!.pixels();
        // Along the white strand, which runs from top right to bottom left through the middle.
        const line: number[] = [];
        for (let k = -90; k <= 90; k++) line.push(data[((height / 2 + k) * width + width / 2 - k) * 4 + 1]!);
        const [top, bottom] = [Math.max(...line.slice(0, 60)), Math.min(...line)];
        // The first dark place. A highlight runs through the black strand, and the darkest pixel may lie beyond it.
        const dark = line.findIndex((value) => value <= bottom + (top - bottom) * 0.1);
        const [high, low] = [bottom + (top - bottom) * 0.75, bottom + (top - bottom) * 0.4];
        let [start, end] = [dark, 0];
        while (start > 0 && line[start]! < low) start--;
        end = start;
        while (end > 0 && line[end]! < high) end--;
        return { contrast: top - bottom, edge: start - end };
      });
      console.log(`crossing ${backend}: contrast ${widths.contrast}, edge ${widths.edge} px wide`);
      await noErrors();
      expect(widths.contrast).toBeGreaterThan(90);
      expect(widths.edge).toBeLessThanOrEqual(4);
    });

    test('threads far thinner than a particle stay thin and whole', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await look(page, ...BESIDE);
      await rememberEmpty(page);
      await show(page, 'threads', INK, tierOf(backend));
      const seen: number[][] = [[], [], [], []];
      const gaps = [0, 0, 0, 0];
      for (let frame = 0; frame < 8; frame++) {
        await advance(page, 1);
        // Each thread from drop to drop, row by row.
        const rows = await page.evaluate(async () => {
          const { width, height, data } = await window.fluidChecks!.pixels();
          const before = window.emptyPicture!;
          const scale = height / (2 * Math.tan((20 * Math.PI) / 180) * 1.15);
          return [0, 1, 2, 3].map((k) => {
            const middle = width / 2 + (k - 1.5) * 0.09 * scale;
            return Array.from({ length: Math.floor(0.4 * scale) }, (_, row) => {
              let count = 0;
              for (let x = Math.round(middle - 0.03 * scale); x < middle + 0.03 * scale; x++) {
                const i = (Math.round(height / 2 - 0.2 * scale + row) * width + x) * 4;
                if (Math.abs(data[i]! - before[i]!) + Math.abs(data[i + 1]! - before[i + 1]!) + Math.abs(data[i + 2]! - before[i + 2]!) > 60) count++;
              }
              return count;
            });
          });
        });
        rows.forEach((widths, k) => {
          gaps[k]! += widths.filter((width) => width === 0).length;
          seen[k]!.push(...widths.slice(Math.floor(widths.length * 0.4), Math.ceil(widths.length * 0.6)));
        });
      }
      if (backend === 'webgpu') await shoot(page, 'threads');
      const widths = seen.map((rows) => ({ narrowest: Math.min(...rows), mean: rows.reduce((a, b) => a + b, 0) / rows.length, widest: Math.max(...rows) }));
      console.log(`threads ${backend}: rows without thread ${gaps.join(' ')}, middle ${JSON.stringify(widths)}`);
      await noErrors();
      expect(gaps).toEqual([0, 0, 0, 0]);
      // The thickest of them is 0.009 wide, which is 8 pixels.
      expect(widths[0]!.widest).toBeLessThanOrEqual(12);
      expect(widths[3]!.widest).toBeLessThanOrEqual(5);
      for (let k = 1; k < 4; k++) expect(widths[k]!.mean).toBeLessThan(widths[k - 1]!.mean);
    });

    test('white fluid has no black dots', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await patch(page, { 'fluid.glue.color': '#ffffff', 'fluid.glue.transparency': 0 });
      await look(page, ...BESIDE);
      await show(page, 'rope', GLUE, tierOf(backend));
      await advance(page, 3);
      const dark = await page.evaluate(async () => {
        const { width, height, data } = await window.fluidChecks!.pixels();
        let count = 0;
        for (let y = 0; y < height; y++) for (let x = Math.floor(width / 3); x < (width * 2) / 3; x++) if (data[(y * width + x) * 4 + 1]! < 25) count++;
        return count;
      });
      await noErrors();
      expect(dark).toBe(0);
    });

    test('fluid in front covers the fabric, fluid behind shows only through the openings', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await patch(page, { 'fluid.ink.color': '#e01010', 'fluid.ink.transparency': 0 });
      await look(page, [-0.16, 1.9, 0.5], [-0.16, 0.8, 0]);
      await rememberEmpty(page);
      await show(page, 'layers', INK, tierOf(backend));
      await advance(page, 2);
      if (backend === 'webgpu') await shoot(page, 'behind-net');
      const shares = await page.evaluate(async () => {
        const { width, height, data } = await window.fluidChecks!.pixels();
        const before = window.emptyPicture!;
        const count = (from: number, to: number) => {
          let [threads, coveredThreads, openings, filledOpenings] = [0, 0, 0, 0];
          for (let y = Math.floor(height * 0.3); y < height * 0.46; y++) {
            for (let x = Math.floor(width * from); x < width * to; x++) {
              const i = (y * width + x) * 4;
              const was = before[i + 1]!;
              const red = data[i]! - data[i + 1]! > 70;
              if (was < 28) [threads, coveredThreads] = [threads + 1, coveredThreads + Number(red)];
              else if (was > 120) [openings, filledOpenings] = [openings + 1, filledOpenings + Number(red)];
            }
          }
          return { threads, covered: coveredThreads / threads, filled: filledOpenings / openings };
        };
        return { left: count(0.36, 0.42), right: count(0.58, 0.64) };
      });
      console.log(`layers ${backend}: ${JSON.stringify(shares)}`);
      await noErrors();
      expect(Math.min(shares.left.threads, shares.right.threads)).toBeGreaterThan(200);
      const [inFront, behind] = shares.left.covered > shares.right.covered ? [shares.left, shares.right] : [shares.right, shares.left];
      expect(inFront.covered).toBeGreaterThan(0.97);
      expect(behind.covered).toBeLessThan(0.03);
      expect(behind.filled).toBeGreaterThan(0.6);
    });

    test('the colour gets darker with the thickness', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await patch(page, { 'fluid.jelly.transparency': 0.85, 'fluid.jelly.gloss': 0 });
      await look(page, [1.6, 0, 2.6], [1.6, 0, 1.2]);
      await show(page, 'wedge', JELLY, tierOf(backend));
      await advance(page, 2);
      const steps = await page.evaluate(async () => {
        const { width, height, data } = await window.fluidChecks!.pixels();
        return [0.38, 0.44, 0.5, 0.56, 0.62].map((x) => {
          let sum = 0;
          for (let dy = -20; dy < 20; dy++) for (let dx = -12; dx < 12; dx++) {
            const i = ((height / 2 + dy) * width + Math.floor(width * x) + dx) * 4;
            sum += data[i]! * 0.2126 + data[i + 1]! * 0.7152 + data[i + 2]! * 0.0722;
          }
          return sum / 960;
        });
      });
      console.log(`thickness ${backend}: brightness ${steps.map((value) => value.toFixed(0)).join(' > ')}`);
      await noErrors();
      for (let i = 1; i < steps.length; i++) expect(steps[i]!).toBeLessThan(steps[i - 1]!);
    });

    test('transparency 1 shows the net through the fluid', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      await look(page, [-0.16, 1.9, 0.5], [-0.16, 0.8, 0]);
      const contrast = () => page.evaluate(async () => {
        const { width, height, data } = await window.fluidChecks!.pixels();
        const values: number[] = [];
        for (let y = Math.floor(height * 0.3); y < height * 0.46; y++) {
          for (let x = Math.floor(width * 0.58); x < width * 0.64; x++) values.push(data[(y * width + x) * 4 + 1]!);
        }
        values.sort((a, b) => a - b);
        return values[Math.floor(values.length * 0.95)]! - values[Math.floor(values.length * 0.05)]!;
      });
      await show(page, 'layers', INK, tierOf(backend));
      const seen: number[] = [];
      for (const transparency of [0, 1]) {
        await patch(page, { 'fluid.ink.transparency': transparency, 'fluid.ink.color': '#b0b0ff' });
        await advance(page, 2);
        seen.push(await contrast());
      }
      console.log(`net through the fluid ${backend}: contrast ${seen[0]} at transparency 0, ${seen[1]} at 1`);
      await noErrors();
      expect(seen[1]!).toBeGreaterThan(80);
      expect(seen[1]!).toBeGreaterThan(seen[0]! * 1.5);
    });

    test('the picture is opaque, with and without fluid, and rebinding leaks nothing', async ({ page }) => {
      const { noErrors } = await open(page, server, backend);
      const opaque = () => page.evaluate(async () => {
        const { data } = await window.fluidChecks!.pixels();
        for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
        return true;
      });
      await advance(page, 1);
      expect(await opaque()).toBe(true);
      await show(page, 'pour', WATER, tierOf(backend));
      await advance(page, 2);
      expect(await opaque()).toBe(true);
      const counts = async () => {
        await page.evaluate(() => window.fluidChecks!.reload());
        await advance(page, 2);
        return page.evaluate(() => window.fluidChecks!.counts());
      };
      await counts();
      const before = await counts();
      for (let i = 0; i < 3; i++) await counts();
      expect(await counts()).toEqual(before);
      await noErrors();
    });
  });
}

test('sorting holds on the finer mesh of the real fabric', async ({ page }) => {
  test.setTimeout(90_000);
  const { noErrors } = await open(page, server, 'webgpu', 'high');
  await show(page, 'pour', INK);
  await look(page, ...POUR);
  await advance(page, 3);
  await shoot(page, 'real-fabric');
  await show(page, 'layers', INK);
  await look(page, [-0.16, 1.9, 0.5], [-0.16, 0.8, 0]);
  await advance(page, 3);
  await shoot(page, 'real-fabric-layers');
  await noErrors();
});

test.describe('shots', () => {
  const shot = (name: string, run: (page: Page) => Promise<void>) => test(name, async ({ page }) => {
    const { noErrors } = await open(page, server, 'webgpu');
    await run(page);
    await advance(page, 3);
    await shoot(page, name);
    await noErrors();
  });
  FLUID_IDS.forEach((id, i) => shot(`fluid-${id}`, async (page) => {
    await show(page, id === 'glue' ? 'string' : 'pour', i);
    await look(page, ...(id === 'glue' ? [[0.1, 1.14, 1.12], [-0.17, 0.93, 0]] as const : POUR));
  }));
  shot('refraction-over-net', async (page) => {
    await show(page, 'pour', WATER);
    await look(page, [-0.1, 1.22, 0.62], [-0.17, 0.82, 0.05]);
  });
  shot('rope-close', async (page) => {
    await show(page, 'rope', INK);
    await look(page, [0.1, 0.12, 1.75], [0, 0.05, 1.2]);
  });
  shot('half-resolution', async (page) => {
    await page.evaluate(() => window.fluidChecks!.resolution(innerWidth, innerHeight, 0.5));
    await show(page, 'pour', INK);
    await look(page, ...POUR);
  });
  shot('two-fluids', async (page) => {
    await show(page, 'two');
    await look(page, [0.12, 1.2, 1.15], [-0.16, 0.8, 0]);
  });
  shot('two-fluids-touching', async (page) => {
    await show(page, 'touching');
    await look(page, [0.05, 1.35, 0.7], [-0.17, 0.85, 0]);
  });
});

test.describe('hero', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });
  test('hero', async ({ page }) => {
    const { noErrors } = await open(page, server, 'webgpu');
    await show(page, 'hero');
    await advance(page, 3);
    await shoot(page, 'hero');
    await noErrors();
  });
});
