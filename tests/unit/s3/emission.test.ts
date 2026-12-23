import { describe, expect, it } from 'vitest';
import { TIER_SPECS } from '../../../src/contracts/quality';
import { Emitter } from '../../../src/simCpu/fluid/emit';
import { Particles } from '../../../src/simCpu/fluid/particles';
import { Springs } from '../../../src/simCpu/fluid/springs';
import {
  between, discOffsets, EMISSION_FLOATS, MAX_DISC, Nozzle, SlotRing, type Stream, layerStep } from '../../../src/sim/fluid/emission';

const SPACING = 0.0125;
const stream: Stream = { position: [0, 1, 0], direction: [0, -1, 0], fluid: 'ink', kind: 0, radius: 0.02, speed: 1.2 };
const emit = (nozzle: Nozzle, ring: SlotRing, dt = 1 / 120) => {
  const out = new ArrayBuffer(EMISSION_FLOATS * 4);
  const groups = nozzle.emit(out, 0, stream, ring, SPACING, dt);
  const [first, count, perLayer] = new Uint32Array(out, 0, 3);
  return { groups, first: first!, count: count!, perLayer: perLayer! };
};

describe('discOffsets', () => {
  it('packs the cross-section of a narrow stream, the middle first', () => {
    const disc = discOffsets(0.02, SPACING);
    expect(disc).toHaveLength(12);
    expect(Math.hypot(disc[0]![0], disc[0]![1])).toBeLessThan(Math.hypot(disc[11]![0], disc[11]![1]));
  });

  it('spreads the particles of a layer evenly along it, so that the falling stream makes no rings', () => {
    const ahead = discOffsets(0.02, SPACING).map((offset) => offset[2]).sort((a, b) => a - b);
    const gaps = ahead.map((a, i) => (i ? a - ahead[i - 1]! : a + 1 - ahead.at(-1)!));
    expect(ahead[0]).toBeGreaterThanOrEqual(0);
    expect(ahead.at(-1)).toBeLessThan(1);
    expect(Math.max(...gaps)).toBeLessThan(2 / ahead.length);
  });

  it('keeps a wide stream within the uniform', () => {
    expect(discOffsets(0.2, SPACING)).toHaveLength(MAX_DISC);
  });
});

describe('between', () => {
  it('moves and turns the stream by a share of the way', () => {
    const half = between(stream, { ...stream, position: [1, 1, 0], direction: [1, 0, 0], speed: 2.2 }, 0.5);
    expect(half.position).toEqual([0.5, 1, 0]);
    expect(half.direction).toEqual([Math.SQRT1_2, -Math.SQRT1_2, 0].map((d) => expect.closeTo(d, 9)));
    expect(half.speed).toBeCloseTo(1.7, 9);
  });
});

describe('Nozzle', () => {
  it('passes on the motion of the nozzle, but not from before a pour or across a jump to another arc', () => {
    const nozzle = new Nozzle();
    const ring = new SlotRing(10_000);
    const out = new ArrayBuffer(EMISSION_FLOATS * 4);
    const drift = (x: number) => {
      nozzle.emit(out, 0, { ...stream, position: [x, 1, 0] }, ring, SPACING, 1 / 60);
      return new Float32Array(out)[12 + MAX_DISC * 4]!;
    };
    expect(drift(0)).toBe(0);
    expect(drift(0.01)).toBeCloseTo(0.6, 5);
    expect(drift(0.5)).toBe(0);
    nozzle.stop();
    expect(drift(0.51)).toBe(0);
  });
  it('pours the same volume on High, Medium and Low, and leaves High and the CPU fallback at one layer a spacing', () => {
    const rate = (radius: number, spacing: number) =>
      discOffsets(radius, spacing).length * spacing ** 3 / layerStep(radius, spacing);
    for (const spacing of [0.0155, 0.021]) expect(rate(0.02, spacing)).toBeCloseTo(rate(0.02, SPACING), 8);
    expect(layerStep(0.02, SPACING)).toBeCloseTo(SPACING, 10);
    expect(layerStep(0.02, 0.03)).toBe(0.03);
    // A thin stream on Low would have to fall as separate clumps to match: it stops at two spacings a layer.
    expect(layerStep(0.012, 0.021)).toBe(2 * 0.021);
  });

  it('emits one layer for each spacing that the stream has travelled', () => {
    const nozzle = new Nozzle();
    const ring = new SlotRing(65536);
    let particles = 0;
    for (let substep = 0; substep < 120; substep++) particles += emit(nozzle, ring).count;
    // One second at 1.2 units/s is 96 layers, but for the one that rounding may hold back.
    expect(particles / 12).toBeGreaterThanOrEqual(95);
    expect(particles / 12).toBeLessThanOrEqual(96);
  });

  it('emits nothing until a layer is due', () => {
    expect(emit(new Nozzle(), new SlotRing(65536), 1 / 1000)).toMatchObject({ groups: 0 });
  });
});

describe('SlotRing', () => {
  it('replaces the oldest particles once the budget is used', () => {
    const ring = new SlotRing(100);
    expect([ring.take(60), ring.take(60), ring.take(10)]).toEqual([0, 60, 20]);
    expect(ring.used).toBe(100);
  });

  it('hands back the slots that fall out of a smaller budget', () => {
    const ring = new SlotRing(100);
    ring.take(80);
    expect(ring.resize(50)).toEqual([50, 80]);
    expect(ring.used).toBe(50);
    expect(ring.take(10)).toBeLessThan(50);
    expect(ring.resize(100)).toBeNull();
  });

  it('starts from the first slot after a clear', () => {
    const ring = new SlotRing(100);
    ring.take(30);
    ring.clear();
    expect([ring.used, ring.take(5)]).toEqual([0, 0]);
  });
});

describe('Emitter of the CPU fallback', () => {
  it('leaves no bands where the layers lie farther apart than one spacing', () => {
    const spacing = TIER_SPECS.medium.particleSpacing;
    const pour: Stream = { position: [0, 0, 0], direction: [0, -1, 0], fluid: 'ink', kind: 0, radius: 0.02, speed: 1.2 };
    const step = layerStep(pour.radius, spacing);
    const perLayer = discOffsets(pour.radius, spacing).length;
    expect(step).toBeGreaterThan(1.2 * spacing);
    const emitter = new Emitter(4096, spacing);
    const particles = new Particles(4096);
    const springs = new Springs(4096);
    // Two and a half layers a substep, so that substeps with two layers and with three both occur.
    const dt = (2.5 * step) / pour.speed;
    let count = 0;
    for (let i = 0; i < 8; i++) {
      // What is already out falls on, without gravity.
      for (let slot = 0; slot < count; slot++) particles.position[slot * 3 + 1]! -= pour.speed * dt;
      emitter.emit(particles, springs, pour, 0, 1, dt, [0, 0, 0], 7);
      count = emitter.ring.used;
    }
    const along = Array.from({ length: count }, (_, slot) => -particles.position[slot * 3 + 1]!).sort((a, b) => a - b);
    const gaps = along.slice(1).map((at, i) => at - along[i]!);
    // The jitter moves each particle by up to a twentieth of the spacing.
    expect(Math.max(...gaps)).toBeLessThan((1.5 * step) / perLayer + 0.1 * spacing);
  });
});
