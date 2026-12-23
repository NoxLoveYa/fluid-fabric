// Which snapshot of fabricState holds which state: a ring of undo steps, one per stroke that tore something.

export const UNDO_STEPS = 8;
/** Besides the undo steps, room for the strokes whose tears are not reported yet. */
export const SNAPSHOT_SLOTS = UNDO_STEPS + 4;

export class TearHistory {
  /** Slots of the undo steps, the oldest first. */
  private steps: number[] = [];
  /** Strokes of which no tear is reported yet, the oldest first. */
  private waiting: { serial: number; slot: number }[] = [];
  private stroke = 0;

  get depth(): number {
    return this.steps.length;
  }

  /** The number of the stroke under way, for `commit`. */
  get serial(): number {
    return this.stroke;
  }

  /** A new stroke begins: the slot to copy the present state into. */
  begin(): number {
    this.stroke++;
    const used = new Set([...this.steps, ...this.waiting.map((each) => each.slot)]);
    // With no slot free, the oldest waiting stroke gives up its own: it has torn nothing in all that time.
    if (used.size === SNAPSHOT_SLOTS) used.delete(this.waiting.shift()!.slot);
    let slot = 0;
    while (used.has(slot)) slot++;
    this.waiting.push({ serial: this.stroke, slot });
    return slot;
  }

  /** The stroke of this number tore something. True when that adds an undo step. */
  commit(serial: number): boolean {
    const at = this.waiting.findIndex((each) => each.serial === serial);
    if (at < 0) return false;
    // Reports come in order, so the strokes before this one tore nothing.
    this.steps.push(this.waiting.splice(0, at + 1)[at]!.slot);
    if (this.steps.length > UNDO_STEPS) this.steps.shift();
    return true;
  }

  /** Takes back the last step: the slot to restore, or null when there is none. */
  undo(): number | null {
    const slot = this.steps.pop();
    if (slot === undefined) return null;
    // What a stroke under way still tears belongs to no step.
    this.waiting = [];
    return slot;
  }

  clear(): void {
    this.steps = [];
    this.waiting = [];
  }
}
