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
});
