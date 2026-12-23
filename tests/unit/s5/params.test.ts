// The uniform block of the maps: what the shaders of src/sim/coupling/maps read.

import { describe, expect, it } from 'vitest';
import { TIER_SPECS } from '../../../src/contracts/quality';
import { defaultSettings, FLUID_IDS } from '../../../src/contracts/settings';
import { linearColor, MAPS_BYTES, writeMaps, type MapsTick } from '../../../src/sim/coupling/maps/params';

const GRID = { cells: [64, 512], closedV: true, uvWorldSize: [1, 8] } as const;
const STEP: MapsTick = { dt: 1 / 60, gravity: [0, -9.8, 0], slots: 100, tick: 6, wipe: null };

const DEFAULT_SETTINGS = defaultSettings();

function write(settings = DEFAULT_SETTINGS, step = STEP) {
  const data = new ArrayBuffer(2 * MAPS_BYTES);
  writeMaps(data, MAPS_BYTES, GRID, TIER_SPECS.high, settings, step);
  return {
    before: new Uint32Array(data, 0, MAPS_BYTES / 4),
    words: new Uint32Array(data, MAPS_BYTES),
    floats: new Float32Array(data, MAPS_BYTES),
  };
}

describe('linearColor', () => {
  it('turns an sRGB hex colour into linear light', () => {
    expect(linearColor('#000000')).toEqual([0, 0, 0]);
    expect(linearColor('#ffffff')).toEqual([1, 1, 1]);
    expect(linearColor('#808080')[0]).toBeCloseTo(0.2159, 4);
    expect(linearColor('#0a0a0a')[0]).toBeCloseTo(10 / 255 / 12.92, 6);
  });
});

describe('writeMaps', () => {
  it('gives the size of the maps, the stripe of the tick and only writes its own block', () => {
    const { before, words, floats } = write();
    const texels = TIER_SPECS.high.texelsPerCell;
    expect([...words.slice(0, 4)]).toEqual([64 * texels, 512 * texels, texels, 1]);
    expect(floats[4]).toBeCloseTo(1 / (64 * texels), 9);
    expect(floats[5]).toBeCloseTo(8 / (512 * texels), 9);
    expect([...words.slice(16, 19)]).toEqual([100, 6, 2]);
    expect([...floats.slice(12, 16)]).toEqual([0, -1, 0, 1]);
    expect(before.every((word) => word === 0)).toBe(true);
  });

  it('has no downhill without gravity', () => {
    expect(write(DEFAULT_SETTINGS, { ...STEP, gravity: [0, 0, 0] }).floats[15]).toBe(0);
  });

  it('lets latex soak nothing and marks a net', () => {
    const latex = write({ ...DEFAULT_SETTINGS, 'fabric.type': 'latex' }).floats;
    expect([...latex.slice(20, 24)]).toEqual([0, 0, 1, 0]);
    const net = write({ ...DEFAULT_SETTINGS, 'fabric.type': 'fishnet' }).floats;
    expect(net[20]).toBeGreaterThan(0);
    expect([...net.slice(22, 24)]).toEqual([0, 1]);
  });

  it('names the fluid being poured and gives the numbers of each', () => {
    const { words, floats } = write({ ...DEFAULT_SETTINGS, 'pour.fluid': 'ink', 'fluid.ink.dryingSpeed': 0.25 });
    expect(words[19]).toBe(FLUID_IDS.indexOf('ink'));
    const ink = 32 + FLUID_IDS.indexOf('ink') * 8;
    expect(floats[ink + 4]).toBe(0.25);
    expect([...floats.slice(ink, ink + 3)])
      .toEqual(linearColor(DEFAULT_SETTINGS['fluid.ink.color']).map(Math.fround));
  });

  it('gives the brush of a wipe', () => {
    const wipe = { origin: [1, 2, 3], radius: 0.5, direction: [0, 0, -1], reach: 9 } as const;
    expect([...write(DEFAULT_SETTINGS, { ...STEP, wipe }).floats.slice(24, 32)]).toEqual([1, 2, 3, 0.5, 0, 0, -1, 9]);
  });
});
