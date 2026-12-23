// The counting sort of the particles into cells of one kernel radius, and the pairs that are closer than that. The grid
// wraps every 32 cells, so the 27 cells around a point never share a bucket. Each pair is listed once, with its offset
// and distance, which the density and the springs read: the particles move only when the corrections are applied.

import type { Particles } from './particles';

const CELLS = 32 * 32 * 32;
/** Most partners that one particle lists. */
const MOST = 64;

export class Neighbours {
  /** The pairs of particle i are pairs start[i] up to start[i + 1]; their other particle is `other`. */
  readonly start: Int32Array;
  readonly other: Int32Array;
  /** By pair: from the other particle to particle i (three), and the distance. */
  readonly offset: Float32Array;
  /** Partners of each particle, both ways. */
  readonly count: Int32Array;
  private readonly end = new Int32Array(CELLS);
  private readonly key: Int32Array;
  private readonly keys: Int32Array;
  private readonly ranges = new Int32Array(32);

  constructor(capacity: number) {
    this.start = new Int32Array(capacity + 1);
    this.other = new Int32Array(capacity * MOST);
    this.offset = new Float32Array(capacity * MOST * 4);
    this.count = new Int32Array(capacity);
    this.key = new Int32Array(capacity);
    this.keys = new Int32Array(capacity);
  }

  /**
   * Copies the live particles of the first `used` slots into cell order. `guess` holds their predicted positions by
   * slot, `h` is the size of a cell.
   */
  sort(particles: Particles, used: number, guess: Float64Array, h: number): void {
    const { end, key, keys } = this;
    const { mass, position, sorted, slot, start, x, share, bits, flags } = particles;
    const scale = 1 / h;
    end.fill(0);
    for (let s = 0; s < used; s++) {
      if (!(mass[s]! > 0)) continue;
      const cell = (Math.floor(guess[s * 3]! * scale) & 31) | ((Math.floor(guess[s * 3 + 1]! * scale) & 31) << 5)
        | ((Math.floor(guess[s * 3 + 2]! * scale) & 31) << 10);
      key[s] = cell;
      end[cell] = end[cell]! + 1;
    }
    let sum = 0;
    for (let c = 0; c < CELLS; c++) {
      const n = end[c]!;
      end[c] = sum;
      sum += n;
    }
    // After the scan the table holds cell starts; afterwards it holds cell ends.
    sorted.fill(-1);
    for (let s = 0; s < used; s++) {
      if (!(mass[s]! > 0)) continue;
      const cell = key[s]!;
      const at = end[cell]!;
      end[cell] = at + 1;
      const i = at * 3;
      const j = s * 3;
      x[i] = guess[j]!;
      x[i + 1] = guess[j + 1]!;
      x[i + 2] = guess[j + 2]!;
      start[i] = position[j]!;
      start[i + 1] = position[j + 1]!;
      start[i + 2] = position[j + 2]!;
      share[at] = mass[s]!;
      bits[at] = flags[s]!;
      slot[at] = s;
      sorted[s] = at;
      keys[at] = cell;
    }
    particles.live = sum;
  }

  /** Lists the pairs of the sorted particles that are closer than `h`, the size of the cells of the sort. */
  find(particles: Particles, h: number): void {
    const { start, other, offset, count, end, keys, ranges } = this;
    const { x, live } = particles;
    const reach = h * h;
    count.fill(0, 0, live);
    let pairs = 0;
    for (let i = 0; i < live; i++) {
      start[i] = pairs;
      const cell = keys[i]!;
      const cx = cell & 31;
      const cy = (cell >> 5) & 31;
      const cz = (cell >> 10) & 31;
      const px = x[i * 3]!, py = x[i * 3 + 1]!, pz = x[i * 3 + 2]!;
      // The own cell behind this particle and the next one along x, then half of the rows around.
      let used = 0;
      ranges[used++] = i + 1;
      if (cx < 31) ranges[used++] = end[cell + 1]!;
      else {
        ranges[used++] = end[cell]!;
        const wrapped = cell - 31;
        ranges[used++] = wrapped > 0 ? end[wrapped - 1]! : 0;
        ranges[used++] = end[wrapped]!;
      }
      for (let row = 0; row < 4; row++) {
        const dy = row === 0 ? 1 : row - 2;
        const dz = row === 0 ? 0 : 1;
        const base = (((cy + dy) & 31) << 5) | (((cz + dz) & 31) << 10);
        if (cx > 0 && cx < 31) {
          const first = base + cx - 1;
          ranges[used++] = first > 0 ? end[first - 1]! : 0;
          ranges[used++] = end[first + 2]!;
        } else {
          for (let dx = -1; dx <= 1; dx++) {
            const c = base + ((cx + dx) & 31);
            ranges[used++] = c > 0 ? end[c - 1]! : 0;
            ranges[used++] = end[c]!;
          }
        }
      }
      const last = pairs + MOST;
      let near = 0;
      for (let r = 0; r < used; r += 2) {
        for (let j = ranges[r]!, to = ranges[r + 1]!; j < to; j++) {
          const dx = px - x[j * 3]!, dy = py - x[j * 3 + 1]!, dz = pz - x[j * 3 + 2]!;
          const r2 = dx * dx + dy * dy + dz * dz;
          if (r2 >= reach || pairs >= last) continue;
          const at = pairs * 4;
          offset[at] = dx;
          offset[at + 1] = dy;
          offset[at + 2] = dz;
          offset[at + 3] = Math.sqrt(r2);
          other[pairs++] = j;
          count[j] = count[j]! + 1;
          near++;
        }
      }
      count[i] = count[i]! + near;
    }
    start[live] = pairs;
  }
}
