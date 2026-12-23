// The held pointers of the fluid tools: pour and wipe. Blow acts on fabric and fluid alike, so it comes from the
// fabric tools. No GPU here.

import type { PointerSample, SimTool } from '../../contracts/simulation';

export const FLUID_TOOLS: ReadonlySet<SimTool> = new Set(['pour', 'wipe']);

export class FluidPointers {
  private readonly held = new Map<number, PointerSample>();

  handle(samples: readonly PointerSample[]): void {
    for (const sample of samples) {
      const { pointerId, phase, tool } = sample;
      if (phase === 'up' || phase === 'cancel') this.held.delete(pointerId);
      else if (phase === 'down' && FLUID_TOOLS.has(tool)) this.held.set(pointerId, sample);
      // A move without a down belongs to a pointer that a reset has let go.
      else if (phase === 'move' && this.held.has(pointerId)) this.held.set(pointerId, sample);
    }
  }

  /** The latest sample of a pointer that holds the tool. */
  of(tool: SimTool): PointerSample | null {
    for (const sample of this.held.values()) if (sample.tool === tool) return sample;
    return null;
  }

  clear(): void {
    this.held.clear();
  }
}
