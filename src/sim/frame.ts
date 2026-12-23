// The order of one frame. Later parts add their passes here, at the place in the substep where they belong
// (docs/ARCHITECTURE.md, "One solver, four fluids").

import { MAX_TICKS_PER_FRAME, TICK_RATE } from '../contracts/quality';
import type { PassTimer } from '../gpu/timing';
import type { Fabric } from './fabric/fabric';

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

/** The passes of one frame: the ticks, then one output pass. */
export function recordFrame(encoder: GPUCommandEncoder, timer: PassTimer, fabric: Fabric, plan: FramePlan): void {
  const run = (label: string, record: (pass: GPUComputePassEncoder) => void) => {
    const pass = timer.pass(encoder, label);
    record(pass);
    pass.end();
  };
  if (plan.rescale) run('fabric', (pass) => fabric.rescale(pass));
  for (let tick = 0; tick < plan.ticks; tick++) {
    for (let substep = 0; substep < plan.substeps; substep++) {
      run('fabric', (pass) => fabric.substep(pass, plan.iterations));
    }
  }
  if (plan.ticks > 0 || plan.refresh) run('output', (pass) => fabric.writeOutputs(pass));
}
