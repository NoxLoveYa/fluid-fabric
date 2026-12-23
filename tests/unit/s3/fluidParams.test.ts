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

  it('leaves the fluids that run as they were: no firmness, no static friction, pull from stickiness alone', () => {
    for (const id of ['ink', 'water', 'glue'] as const) {
      const { firm, hold, adhesion, netAdhesion } = of(id);
      const pull = 60 * settings[`fluid.${id}.stickiness`];
      expect([firm, hold, adhesion, netAdhesion]).toEqual([0, 0, pull, pull]);
    }
  });

  it('holds a jelly lump harder the stickier it is, and not at all with a pull when it is dry', () => {
    const [dry, half, sticky] = [0, 0.35, 0.6].map((s) => of('jelly', { 'fluid.jelly.stickiness': s }));
    expect(dry!.firm).toBeGreaterThan(0);
    expect(dry!.netAdhesion).toBe(0);
    expect(half!.netAdhesion).toBeGreaterThan(dry!.netAdhesion);
    expect(sticky!.netAdhesion).toBeGreaterThan(half!.netAdhesion);
    // The bare object pulls a firm fluid no harder than any other.
    expect(half!.adhesion).toBe(60 * 0.35);
    expect(half!.hold).toBeGreaterThan(dry!.hold);
    expect(sticky!.hold).toBeGreaterThan(half!.hold);
    expect(sticky!.hold).toBeLessThanOrEqual(0.95);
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

  it('wobbles an elastic fluid alone, a firmer one faster and for longer', () => {
    expect([of('ink').wobbleGain, of('water').wobbleGain, of('glue').wobbleGain]).toEqual([0, 0, 0]);
    const [soft, firm] = [0.6, 1].map((e) => of('jelly', { 'fluid.jelly.elasticity': e }));
    expect(soft!.wobbleGain).toBeGreaterThan(0);
    expect(firm!.wobbleStiffness).toBeGreaterThan(soft!.wobbleStiffness);
    const ratio = (n: typeof soft) => n!.wobbleDamping / (2 * Math.sqrt(n!.wobbleStiffness));
    expect(ratio(firm)).toBeLessThan(ratio(soft));
    expect(ratio(firm)).toBeGreaterThan(0);
  });

  it('pulls only a firm fluid towards the object after it has touched the net', () => {
    expect([of('ink').objectGrip, of('water').objectGrip, of('glue').objectGrip]).toEqual([0, 0, 0]);
    expect(of('jelly').objectGrip).toBeGreaterThan(0);
    expect(of('jelly', { 'fluid.jelly.stickiness': 0 }).objectGrip).toBe(0);
  });
});
