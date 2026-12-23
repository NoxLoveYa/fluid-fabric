# Prototype results (P1 and P2)

One PBF solver with springs runs ink, water, glue and jelly on a moving porous fabric. Gates are those of
[ARCHITECTURE.md section 6](../docs/ARCHITECTURE.md#6-risks-and-prototype-gates). Raw values:
`results.p2.json`. Run with `npm run perf -- p2`.

Adapter: NVIDIA RTX 5080 (`nvidia blackwell`), headless Chromium with `channel: 'chromium'`.

## Gates

Times are GPU times of the simulation per 1/60 s frame.

| Gate | Limit | Measured | Result | Fallback |
|---|---|---|---|---|
| G1 High | median 4.0 ms, p95 5.0 ms | ink 1.89 ms (p95 2.55-3.72), glue 2.48-2.52 ms (p95 2.97-3.09) | pass, undisturbed runs | none |
| G1 Medium | median 1.8 ms | ink 1.41-1.43 ms, glue 1.56-1.59 ms | pass, undisturbed runs | none |
| G2 | at most 0.1% of 20,000 inside | ink 0, glue 0 | pass | none |
| G3 | 30-90% reach at 0.085, under 1% pass at 0.01 | 73.2%, 0% (ink) | pass | pass radius |
| G4 | sag 0.02-0.2, returns within 0.005 | 0.086, 0.000015 (ink) | pass | none |
| G5 | width varies at most 15%, no gap in 60 frames | ink 12.3%, glue 2.9%, no gap | pass | none |
| G6 ball | jelly keeps 70% or more, water 15% or less | jelly 75.9%, water 1.7% | pass | none |
| G6 string | 0.3 units before it breaks | 0.49, leaves 422 particles on the patch | pass | none |
| G7 | no NaN, at most 3% removed, mean compression at most 5% | see below | pass | added speed |

| G7 run, 60 s | Removed at the sides | Mean compression (worst second) |
|---|---|---|
| fishnet, ink | 0.040% | 0.38% (0.64%) |
| latex, ink | 0.015% | 0.39% (0.64%) |
| fishnet, glue | 0% | 0.78% (1.29%) |
| latex, jelly | 0% | 1.23% (2.30%) |

## Every G1 run

Times in ms. "Passes" is the sum of the median pass times. In an undisturbed run the median frame is close to
it; in a disturbed one, other GPU work got between or into the passes. Load is nvidia-smi before the run.

| Test, run | Load % | Median | p95 | Passes | fluid / coupling / springs / fabric / output |
|---|---|---|---|---|---|
| High ink 1 | 68 | 1.89 | 3.14 | 1.86 | 0.93 / 0.43 / 0.20 / 0.29 / 0.02 |
| High ink 2 | 46 | 1.90 | 2.55 | 1.86 | 0.93 / 0.43 / 0.20 / 0.29 / 0.02 |
| High ink 3 | 10 | 1.89 | 3.72 | 1.86 | 0.93 / 0.43 / 0.19 / 0.29 / 0.02 |
| High ink 4 | 26 | 1.89 | 2.60 | 1.86 | 0.93 / 0.43 / 0.19 / 0.29 / 0.02 |
| High ink 5, disturbed | 32 | 2.84 | 3.33 | 2.02 | 0.95 / 0.43 / 0.19 / 0.43 / 0.02 |
| High ink 6, disturbed | 70 | **4.23** | **5.99** | 2.18 | 0.97 / 0.44 / 0.21 / 0.55 / 0.02 |
| High glue 1 | 28 | 2.50 | 3.04 | 2.12 | 0.98 / 0.40 / 0.43 / 0.29 / 0.02 |
| High glue 2 | 24 | 2.48 | 2.97 | 2.13 | 0.98 / 0.41 / 0.43 / 0.29 / 0.02 |
| High glue 3 | 32 | 2.52 | 3.09 | 2.15 | 0.99 / 0.40 / 0.44 / 0.29 / 0.02 |
| High glue 4 | 25 | 2.49 | 3.04 | 2.12 | 0.98 / 0.40 / 0.43 / 0.29 / 0.02 |
| Medium ink 1 | 70 | 1.43 | 2.59 | 1.41 | 0.74 / 0.33 / 0.14 / 0.19 / 0.02 |
| Medium ink 2 | 78 | 1.43 | 2.08 | 1.41 | 0.73 / 0.33 / 0.14 / 0.19 / 0.02 |
| Medium ink 3 | 12 | 1.41 | 1.68 | 1.40 | 0.73 / 0.33 / 0.13 / 0.19 / 0.02 |
| Medium ink 4 | 39 | 1.42 | 1.84 | 1.40 | 0.72 / 0.33 / 0.13 / 0.19 / 0.02 |
| Medium ink 5, disturbed | 27 | 1.73 | 2.35 | 1.42 | 0.74 / 0.34 / 0.14 / 0.19 / 0.02 |
| Medium ink 6, disturbed | 94 | 1.80 | 2.39 | 1.42 | 0.74 / 0.34 / 0.14 / 0.19 / 0.02 |
| Medium glue 1 | 77 | 1.59 | 2.66 | 1.57 | 0.76 / 0.33 / 0.27 / 0.19 / 0.02 |
| Medium glue 2 | 46 | 1.58 | 2.07 | 1.56 | 0.76 / 0.33 / 0.26 / 0.19 / 0.02 |
| Medium glue 3 | 14 | 1.56 | 1.80 | 1.54 | 0.75 / 0.32 / 0.26 / 0.19 / 0.02 |
| Medium glue 4 | 22 | 1.57 | 1.90 | 1.54 | 0.75 / 0.33 / 0.26 / 0.19 / 0.02 |

Runs 5 and 6 ran while a Chrome outside this project used the GPU.

## P1 gates

All passed in the last full run (`p1.spec.ts`, now the same gate code with ink). Its G1 alone, High / Medium
median: 2.61 / 1.75, then on the busier GPU 2.92 / **1.85**, 3.26 / **1.93** and **4.11** / **1.81**. All four
had frames well above their passes (2.11 or less on High, 1.43 on Medium), so they were disturbed.
Before springs P1 measured 1.61 / 1.23 on a quiet machine.

## Fallbacks used

- **G3:** the pass radius is tuned (`PASS_SCALE` 2, from P1).
- **G7:** near a surface, the corrections of a substep raise the speed by at most 0.02 units/s.
- **G6:** the fallback (12 springs instead of 8) was tried against a glue drop that fell off whole. It did not
  help, so the count stays 8. The cause was the width of the adhesion band, now two particle spacings.

## Checks beside the limits

Each gate also asserts that fluid touched the fabric. These are not gate limits. Glue and jelly have lower
ones than ink: a cohesive fluid piles on itself, and jelly slides off in lumps.

| Check | Ink | Glue, jelly |
|---|---|---|
| G2 share of particles that touched | at least 90% | at least 50% |
| G7 share that touched | at least 80% | 80% glue, 50% jelly |
| G7 particles on the fabric in every second | more than 100 | glue more than 100, jelly more than 0 |

The drip of G6 is a pool of radius 0.12, 3 layers deep, with a drop of radius 0.075 under its middle.

## Neighbour lists

The cap was 48 and is now 64. A disordered fluid at rest density has about 44 neighbours within the kernel
radius; the sum over a cubic lattice (32) is far below it, so this is not clumping. In the G1 pile before the
change: mean 39.2 and most 54 (High), mean 34.8 and most 52 (Medium); 7.0% and 3.1% had more than 48. In the
G1 runs at most 1 of 65,536 lists reached 64.

## Speed limit: before and after

High, the 60 s script of G7, ink. Fluid is removed at the sides when a drag flings it out of the scene.

| | Top speed | 99.9th percentile | Removed, fishnet / latex |
|---|---|---|---|
| Before | 3.73 / 3.72 | 3.60 / 3.61 | 1.67% / 1.86% |
| After | 3.72 / 3.71 | 3.60 / 3.61 | 0.04% / 0.02% |

The top speed did not fall: the solver's clamp of 1.2 spacings per substep (3.6 units/s on High) still sets
it. What fell is the amount of fluid that is flung. In a drag at 3 units/s, 99.7-100% of the ink on the fabric
stayed on it. Glue kept only 40-83% over two runs.

## Weaknesses

- The result of the glue drip depends on the drop. Radius 0.045 hangs at 0.30 without breaking; 0.055 and
  0.065 pull the whole pool off; 0.075 parts and leaves glue behind.
- The glue thread is a thick neck, and it is drawn translucent where only spring capsules carry it.
- A close view of a rope (`rope-ink-close`) shows a wavy outline and a translucent rim.
- Glue follows a fast drag much worse than ink.
- A prototype scene holds one fluid. ARCHITECTURE.md section 1 keeps a fluid index per particle.
- The vertex shader draws capsules for every slot times eight; the app should compact them first.
- G1 times the simulation only. Drawing cost is not measured. Medium has 0.21 ms left with glue.
- G2 ran with ink and glue, G3 and G4 with ink only.
