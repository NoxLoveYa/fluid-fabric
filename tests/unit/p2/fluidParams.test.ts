import { describe, expect, it } from 'vitest';
import { FLUIDS, fluidNumbers, type FluidSettings } from '../../../proto/sim/fluidParams';

const DT = 1 / 120;
const numbers = (settings: Partial<FluidSettings>, dt = DT) => fluidNumbers({ ...FLUIDS.ink, ...settings }, dt);
/** Time in which a rest length flows, from the share that moves in one substep. */
const flowTime = (elasticity: number) => -DT / Math.log(1 - numbers({ elasticity }).springFlow);

describe('the settings mapping of ARCHITECTURE.md section 1', () => {
  it('breaks a spring at a stretch of 1.1 to 4', () => {
    expect(numbers({ stringiness: 0 }).springBreak).toBeCloseTo(1.1);
    expect(numbers({ stringiness: 1 }).springBreak).toBeCloseTo(4);
  });

  it('lets rest lengths flow in 0.03 s to 60 s, exponentially', () => {
    expect(flowTime(0)).toBeCloseTo(0.03);
    expect(flowTime(1)).toBeCloseTo(60);
    expect(flowTime(0.5)).toBeCloseTo(Math.sqrt(0.03 * 60));
  });

  it('gives stiffness from none upwards with elasticity', () => {
    expect(numbers({ elasticity: 0 }).springStiffness).toBe(0);
    expect(numbers({ elasticity: 1 }).springStiffness).toBeGreaterThan(numbers({ elasticity: 0.1 }).springStiffness);
  });

  it('skips springs only when stringiness and elasticity are both below 0.05', () => {
    expect(numbers({ stringiness: 0.04, elasticity: 0.04 }).springs).toBe(false);
    expect(numbers({ stringiness: 0.05, elasticity: 0 }).springs).toBe(true);
    expect(numbers({ stringiness: 0, elasticity: 0.05 }).springs).toBe(true);
    expect(fluidNumbers(FLUIDS.water, DT).springs).toBe(false);
  });

  it('maps stickiness to 0 to 60 units/s2 of adhesion and 0 to 0.95 of friction', () => {
    expect(numbers({ stickiness: 0 }).adhesion).toBe(0);
    expect(numbers({ stickiness: 1 }).adhesion).toBeCloseTo(60);
    expect(numbers({ stickiness: 0 }, 1 / 30).friction).toBe(0);
    expect(numbers({ stickiness: 1 }, 1 / 30).friction).toBeCloseTo(0.95);
  });

  it('blends more velocity for a more viscous fluid', () => {
    expect(numbers({ viscosity: 0.75 }).xsph).toBeGreaterThan(numbers({ viscosity: 0.02 }).xsph);
  });
});
