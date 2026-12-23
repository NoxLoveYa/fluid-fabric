// Which snapshot of fabricState holds which state: a ring of undo steps, one per stroke that tore something.

export const UNDO_STEPS = 8;
/** One more than the undo steps, so that the snapshot of a stroke under way never overwrites one of them. */
export const SNAPSHOT_SLOTS = UNDO_STEPS + 1;

export class TearHistory {
  private head = 0;
  private count = 0;
  private stroke = 0;
  private kept = 0;

  get depth(): number {
    return this.count;
  }

  /** The number of the stroke under way, for `commit`. */
  get serial(): number {
    return this.stroke;
  }

  /** A new stroke begins: the slot to copy the present state into. */
  begin(): number {
    this.stroke++;
    return this.head;
  }

  /** The stroke of this number tore something. True when that adds an undo step. */
  commit(serial: number): boolean {
    if (serial !== this.stroke || serial === 0 || serial === this.kept) return false;
    this.kept = serial;
    this.head = (this.head + 1) % SNAPSHOT_SLOTS;
    this.count = Math.min(UNDO_STEPS, this.count + 1);
    return true;
  }

  /** Takes back the last step: the slot to restore, or null when there is none. */
  undo(): number | null {
    if (this.count === 0) return null;
    this.count--;
    this.head = (this.head + SNAPSHOT_SLOTS - 1) % SNAPSHOT_SLOTS;
    // What the stroke under way still tears belongs to no step.
    this.stroke++;
    this.kept = this.stroke;
    return this.head;
  }

  clear(): void {
    this.count = 0;
    this.stroke++;
    this.kept = this.stroke;
  }
}
