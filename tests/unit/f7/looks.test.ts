import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { PRESETS } from '../../../src/app/presets';
import { createRandom, createRandomiser, difference, luminance, MIN_DIFFERENCE } from '../../../src/app/randomise';
import { buildShape, POINT } from '../../../src/ui/library/thumbnail/shapes';

const PICTURES = fileURLToPath(new URL('../../../src/ui/library/pictures/', import.meta.url));

/** How far two colours are from each other in red, green and blue, 0 to 441. */
function apart(a: string, b: string): number {
  return Math.hypot(...[1, 3, 5].map((at) => parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16)));
}

test('every preset has a small picture, and no picture is left over', () => {
  expect(readdirSync(PICTURES).sort()).toEqual(PRESETS.map(({ id }) => `${id}.webp`).sort());
  for (const { id } of PRESETS) expect(statSync(`${PICTURES}${id}.webp`).size, id).toBeLessThanOrEqual(12_000);
});

test('the poured fluid of a preset stands out from its fabric or its object', () => {
  for (const { id, patch } of PRESETS) {
    const fluid = patch[`fluid.${patch['pour.fluid']!}.color`]!;
    expect(Math.max(...(['fabric.color', 'object.color'] as const).map((key) => apart(fluid, patch[key]!))), id).toBeGreaterThan(100);
  }
});

test('random looks keep metal under an open net, evening light away, and walls that are not black', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const next = createRandomiser(createRandom(seed));
    for (let i = 0; i < 10; i++) {
      const look = next();
      const name = `seed ${seed}, look ${i}`;
      expect(look['light.environment'], name).not.toBe('sunset');
      if (look['object.metalness']) {
        expect(look['fabric.type'], name).toBe('fishnet');
        expect(luminance(look['object.color']!), name).toBeGreaterThan(0.45);
      }
      if (look['light.environment'] === 'night' || look['light.environment'] === 'neon') expect(luminance(look['background.colorA']!), name).toBeGreaterThan(0.05);
      expect(look, name).not.toHaveProperty('style.mode');
    }
  }
});

test('the ink of a random look stands out from what it is poured on, and water is deeper on light things', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const look = createRandomiser(createRandom(seed))();
    const closed = look['fabric.type'] === 'knit' || look['fabric.type'] === 'latex';
    const ground = closed ? look['fabric.color']! : look['object.color']!;
    for (const other of [look['fabric.color']!, ground]) expect(difference(look['fluid.ink.color']!, other), `seed ${seed}`).toBeGreaterThan(MIN_DIFFERENCE - 0.01);
    expect(luminance(look['fluid.water.color']!) < 0.75, `seed ${seed}`).toBe(look['fabric.type'] === 'lace' || luminance(ground) > 0.3);
  }
});

test('draws the net over the mouth of the seashell without threads that run into one point', () => {
  for (const { rows, columns, points } of buildShape('seashell')) {
    for (let row = 0; row < rows; row++) {
      const part = (from: number) => Array.from({ length: columns }, (_, column) => points[(row * columns + column) * POINT + from]!);
      const spread = (from: number) => Math.max(...part(from)) - Math.min(...part(from));
      // A row whose points are all at one place has one place on the net, too.
      if (spread(0) + spread(1) + spread(2) < 1e-6) expect(spread(6) + spread(7), `row ${row}`).toBeLessThan(1e-6);
    }
  }
});
