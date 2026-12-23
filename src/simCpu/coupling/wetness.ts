// The added weight of wet fabric, through fabric.weight.
// shortcut: a number per vertex that the particles on it raise and that dries by itself. The GPU takes the weight from
// the moisture and film maps (maps/weight.wgsl); part S7d, which brings the maps, takes it from them instead.

import type { FabricSolver } from '../fabric/solver';

/** A soaked vertex weighs this much more, as in maps/weight.wgsl. */
const WET_WEIGHT = 0.8;
/** Share of being soaked that one whole particle adds to a vertex in one second on it. */
const SOAK = 0.6;
/** Seconds in which wet fabric dries to about a third. */
const DRY_TIME = 30;

export class Wetness {
  private readonly wet: Float32Array;

  constructor(private readonly fabric: FabricSolver) {
    this.wet = new Float32Array(fabric.count);
  }

  /** A particle of this mass share rests on the vertex for `dt` seconds. */
  soak(vertex: number, mass: number, dt: number): void {
    const next = this.wet[vertex]! + SOAK * mass * dt;
    this.wet[vertex] = next > 1 ? 1 : next;
  }

  /** Once per frame with the seconds that it simulates. */
  dry(seconds: number): void {
    const { wet } = this;
    const { weight } = this.fabric;
    const keep = Math.exp(-seconds / DRY_TIME);
    for (let v = 0; v < wet.length; v++) {
      wet[v] = wet[v]! * keep;
      weight[v] = WET_WEIGHT * wet[v]!;
    }
  }

  clear(): void {
    this.wet.fill(0);
    this.fabric.weight.fill(0);
  }
}
