import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../../../src/contracts/settings';
import type { FluidId, Settings } from '../../../src/contracts/settings';
import { fluidNumbers } from '../../../src/sim/fluid/fluidParams';

const DT = 1 / 120;
const settings: Settings = defaultSettings();
const of = (fluid: FluidId, patch: Partial<Settings> = {}) => fluidNumbers({ ...settings, ...patch }, fluid, DT);

describe('fluidNumbers', () => {
  it('gives springs only to the fluids that are stringy or elastic', () => {
    expect([of('ink').springs, of('water').springs, of('glue').springs, of('jelly').springs])
      .toEqual([true, false, true, true]);
  });

  it('pulls threads with stringiness alone', () => {
    const stringy = of('water', { 'fluid.water.stringiness': 1 });
    expect(stringy.springStiffness).toBe(0);
    expect(stringy.stringStiffness).toBeGreaterThan(0);
    expect(stringy.springBreak).toBeGreaterThan(of('water').springBreak);
  });

  it('grips a surface harder with stickiness and with elasticity', () => {
    const slick = of('water', { 'fluid.water.stickiness': 0 });
    expect(slick.friction).toBe(0);
    expect(of('water', { 'fluid.water.stickiness': 1 }).friction).toBeGreaterThan(of('water').friction);
    expect(of('water', { 'fluid.water.elasticity': 1 }).friction).toBeCloseTo(1);
  });

  it('throws specks off thin fluids only', () => {
    expect(of('water').splash).toBeGreaterThan(0);
    expect(of('glue').splash).toBe(0);
  });

  it('gives a thread to glue at its defaults, and none to the other fluids or without stringiness', () => {
    expect((['ink', 'water', 'jelly'] as const).map((id) => of(id).threadLife)).toEqual([0, 0, 0]);
    expect(of('glue').threadLife).toBeGreaterThanOrEqual(1);
    expect(of('glue', { 'fluid.glue.stringiness': 0 }).threadLife).toBe(0);
  });

  it('makes the thread of every fluid longer with stringiness, up to a limit', () => {
    for (const id of ['ink', 'water', 'glue'] as const) {
      const depths = [0.5, 0.75, 1].map((s) => of(id, { [`fluid.${id}.stringiness`]: s }).threadDepth);
      expect(depths[0]).toBeGreaterThan(0);
      expect(depths[1]).toBeGreaterThan(depths[0]!);
      expect(depths[2]).toBeGreaterThan(depths[1]!);
      expect(depths[2]).toBeLessThanOrEqual(1.55);
    }
  });
});
