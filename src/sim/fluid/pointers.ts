// The held pointers of the fluid tools: pour, wipe, and poke, which the fabric feels too. Blow acts on fabric and fluid
// alike, so it comes from the fabric tools. No GPU here.

import type { PointerSample, SimTool, Vec3 } from '../../contracts/simulation';
import { HALF_EXTENT, type DistanceField } from '../../geometry/distanceField';
import { raycastField } from '../fabric/pointerHit';
import type { Poke, Wipe } from './params';

export const FLUID_TOOLS: ReadonlySet<SimTool> = new Set(['pour', 'wipe', 'poke']);

/** A finger goes no deeper into a lump than this. */
const DENT_DEEPEST = 0.08;

export class FluidPointers {
  private readonly held = new Map<number, PointerSample>();
  /** Where each held ray pointed at the last tick. */
  private readonly last = new Map<number, Vec3>();

  handle(samples: readonly PointerSample[]): void {
    for (const sample of samples) {
      const { pointerId, phase, tool } = sample;
      if (phase === 'up' || phase === 'cancel') this.held.delete(pointerId);
      else if (phase === 'down' && FLUID_TOOLS.has(tool)) {
        this.held.set(pointerId, sample);
        this.last.set(pointerId, sample.direction);
      }
      // A move without a down belongs to a pointer that a reset has let go.
      else if (phase === 'move' && this.held.has(pointerId)) this.held.set(pointerId, sample);
    }
  }

  /** The latest sample of a pointer that holds the tool. */
  of(tool: SimTool): PointerSample | null {
    for (const sample of this.held.values()) if (sample.tool === tool) return sample;
    return null;
  }

  /**
   * The brush of a held wipe pointer: along its ray up to just behind the object, or through the whole scene beside it.
   * It sweeps from the ray of the last tick, so that a fast wipe leaves no gaps. `ticks` are those of this frame.
   */
  brush(field: DistanceField, radius: number, ticks: number): Wipe | null {
    const sample = this.of('wipe');
    if (!sample) return null;
    const { pointerId, origin, direction } = sample;
    const from = this.last.get(pointerId) ?? direction;
    if (ticks > 0) this.last.set(pointerId, direction);
    // As far as the deepest surface that the sweep passes over, so that it leaves out no strand of the object.
    const hits = [0, 0.25, 0.5, 0.75, 1].map((s) => {
      const [x, y, z] = [0, 1, 2].map((k) => from[k]! + (direction[k]! - from[k]!) * s) as [number, number, number];
      const unit = Math.hypot(x, y, z) || 1;
      return raycastField(field, origin, [x / unit, y / unit, z / unit]);
    }).filter((hit) => hit !== null);
    const reach = hits.length > 0 ? Math.max(...hits) : Math.hypot(...origin) + HALF_EXTENT;
    return { origin, direction, from, radius, reach: reach + radius };
  }

  /** The finger of a held poke pointer: along its ray up to just behind the object, or through the scene beside it. */
  poke(field: DistanceField, radius: number, strength: number): Poke | null {
    const sample = this.of('poke');
    if (!sample) return null;
    const { origin, direction, pressure } = sample;
    const reach = (raycastField(field, origin, direction) ?? Math.hypot(...origin) + HALF_EXTENT) + 0.02;
    return { origin, direction, radius, reach, depth: Math.min(DENT_DEEPEST, radius) * strength * pressure };
  }

  clear(): void {
    this.held.clear();
  }
}
