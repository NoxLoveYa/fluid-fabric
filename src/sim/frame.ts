// The order of one frame. Later parts add their passes here, at the place in the substep where they belong
// (docs/ARCHITECTURE.md, "One solver, four fluids").

import { MAX_TICKS_PER_FRAME, TICK_RATE } from '../contracts/quality';
import type { PassTimer } from '../gpu/timing';
import type { Coupling } from './coupling/contact';
import type { Maps } from './coupling/maps/maps';
import type { Fabric } from './fabric/fabric';
import type { Tearing } from './fabric/tearing/tearing';
import type { Fluid } from './fluid/fluid';

/** Density and spring corrections of one substep, each followed by the contacts. */
const DENSITY_ITERATIONS = 2;

/** Ticks come at a fixed rate of real time. A frame that is too long drops ticks and never catches up. */
export class TickClock {
  private unused = 0;

  advance(deltaSeconds: number, timeScale: number): number {
    this.unused += Math.min(0.05, Math.max(0, deltaSeconds));
    // The small addition keeps 1/60 s at exactly two ticks in spite of rounding.
    const due = Math.floor(this.unused * TICK_RATE + 1e-6);
    this.unused = Math.max(0, this.unused - due / TICK_RATE);
    return timeScale === 0 ? 0 : Math.min(MAX_TICKS_PER_FRAME, due);
  }
}

/** Seconds of one inner step of the fabric: a tick has substeps times iterations of them. */
export function innerStep(timeScale: number, substeps: number, iterations: number): number {
  return timeScale / TICK_RATE / substeps / iterations;
}

export interface FramePlan {
  readonly ticks: number;
  readonly substeps: number;
  readonly iterations: number;
  /** The inner step changed its length since the last tick. */
  readonly rescale: boolean;
  /** The render vertices are stale although no tick runs, as after a reset. */
  readonly refresh: boolean;
}

/**
 * The passes of one frame: the ticks, then the outputs. Returns how to read the counters of the fluid and of the
 * tearing after the submit. `fluid.plan` must have run for the same ticks.
 */
export function recordFrame(
  encoder: GPUCommandEncoder, timer: PassTimer, fabric: Fabric, tearing: Tearing, fluid: Fluid, coupling: Coupling,
  maps: Maps, plan: FramePlan,
): { readFluid: (() => Promise<void>) | null; readTears: (() => Promise<void>) | null } {
  const run = (label: string, record: (pass: GPUComputePassEncoder) => void) => {
    const pass = timer.pass(encoder, label);
    record(pass);
    pass.end();
  };
  if (plan.rescale) run('fabric', (pass) => fabric.rescale(pass));
  const torn = tearing.prepare(encoder, () => timer.pass(encoder, 'fabric'));
  for (let tick = 0; tick < plan.ticks; tick++) {
    for (let substep = 0; substep < plan.substeps; substep++) {
      // The side that a particle is on is taken from where both bodies are before either moves. So the fluid is sorted
      // first, then the fabric moves, and then the contacts are found again.
      const wet = fluid.begin(encoder, tick * plan.substeps + substep);
      if (wet) {
        coupling.begin(encoder);
        run('fluid', (pass) => fluid.sort(pass));
        run('coupling', (pass) => coupling.start(pass));
      }
      run('fabric', (pass) => {
        fabric.substep(pass, plan.iterations);
        // Threads give once per tick, after its last substep.
        if (substep === plan.substeps - 1) tearing.tick(pass);
      });
      if (!wet) continue;
      run('fluid', (pass) => fluid.neighbours(pass));
      run('coupling', (pass) => coupling.find(pass));
      for (let iteration = 0; iteration < DENSITY_ITERATIONS; iteration++) {
        run('fluid', (pass) => {
          fluid.correct(pass);
          fluid.contact(pass);
        });
        run('coupling', (pass) => coupling.contact(pass));
      }
      run('fluid', (pass) => fluid.velocity(pass));
      run('coupling', (pass) => coupling.friction(pass));
      run('fluid', (pass) => fluid.finalize(pass));
    }
    maps.record(encoder, tick, fluid.slots, {
      compute: () => timer.pass(encoder, 'maps'),
      render: (descriptor) => timer.renderPass(encoder, 'maps', descriptor),
    });
  }
  const changed = plan.ticks > 0 || torn;
  if (changed || plan.refresh) run('output', (pass) => fabric.writeOutputs(pass));
  let readFluid: (() => Promise<void>) | null = null;
  if (plan.ticks > 0) {
    readFluid = fluid.writeOutputs(encoder, () => timer.pass(encoder, 'output'));
    if (fluid.slots > 0) run('maps', (pass) => maps.shrink(pass, fluid.slots));
  }
  return { readFluid, readTears: changed ? tearing.report(encoder) : null };
}
