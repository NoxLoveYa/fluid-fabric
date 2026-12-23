// What a drop that hangs under the slab looks like: the shapes that the renderer gets (a ball for each particle, a
// capsule for each string), seen from the side. Lengths and widths are read off that picture.

/** Side of a pixel of the picture. */
const PIXEL = 0.002;
const HALF_WIDTH = 0.4;

export interface Drawn {
  /** Centre and radius of each live particle. */
  readonly particles: ArrayLike<number>;
  /** End and radius of each string. */
  readonly a: ArrayLike<number>;
  /** Other end of each string. */
  readonly b: ArrayLike<number>;
}

export interface Hanging {
  /** How far below the slab the shapes reach that are joined to it. */
  readonly length: number;
  /** Narrowest row between the slab and the given depth, 0 when nothing joins the two. */
  readonly narrowest: number;
  /** Share of the given particles, by their place in `particles`, that is still joined to the slab. */
  readonly held: number;
}

/**
 * Follows the picture from the underside of the slab at height `top`. `drop` are the particles of the drop, and
 * `neckEnd` is the depth where the rows of the neck end.
 */
export function hanging(drawn: Drawn, top: number, height: number, drop: readonly number[], neckEnd: (length: number) => number): Hanging {
  const columns = Math.round((2 * HALF_WIDTH) / PIXEL);
  const rows = Math.round(height / PIXEL);
  const filled = new Uint8Array(columns * rows);
  // A capsule from a to b, seen along z: the pixels within its radius of the segment, at least half a pixel.
  const paint = (ax: number, ay: number, bx: number, by: number, radius: number) => {
    const r = Math.max(radius, 0.75 * PIXEL);
    const column = (x: number) => Math.floor((x + HALF_WIDTH) / PIXEL);
    const row = (y: number) => Math.floor((top - y) / PIXEL);
    const [dx, dy] = [bx - ax, by - ay];
    const square = dx * dx + dy * dy;
    for (let v = Math.max(0, row(Math.max(ay, by) + r)); v <= Math.min(rows - 1, row(Math.min(ay, by) - r)); v++) {
      for (let u = Math.max(0, column(Math.min(ax, bx) - r)); u <= Math.min(columns - 1, column(Math.max(ax, bx) + r)); u++) {
        const [x, y] = [(u + 0.5) * PIXEL - HALF_WIDTH, top - (v + 0.5) * PIXEL];
        const t = square > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / square)) : 0;
        if (Math.hypot(x - ax - t * dx, y - ay - t * dy) <= r) filled[v * columns + u] = 1;
      }
    }
  };
  const { particles, a, b } = drawn;
  for (let i = 0; i < particles.length; i += 4) {
    if (particles[i + 3]! > 0) paint(particles[i]!, particles[i + 1]!, particles[i]!, particles[i + 1]!, particles[i + 3]!);
  }
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3]! > 0) paint(a[i]!, a[i + 1]!, b[i]!, b[i + 1]!, a[i + 3]!);
  }

  // Flood from the rows right under the slab.
  const open: number[] = [];
  const visit = (at: number) => {
    if (filled[at] !== 1) return;
    filled[at] = 2;
    open.push(at);
  };
  for (let at = 0; at < columns * Math.min(rows, 4); at++) visit(at);
  let deepest = 0;
  while (open.length > 0) {
    const at = open.pop()!;
    const [u, v] = [at % columns, Math.floor(at / columns)];
    deepest = Math.max(deepest, v + 1);
    for (let dv = -1; dv <= 1; dv++) {
      for (let du = -1; du <= 1; du++) {
        if (u + du >= 0 && u + du < columns && v + dv >= 0 && v + dv < rows) visit((v + dv) * columns + u + du);
      }
    }
  }
  const length = deepest * PIXEL;

  let narrowest = Infinity;
  // From a few rows under the slab, where the root is.
  const last = Math.min(rows, Math.floor(neckEnd(length) / PIXEL));
  for (let v = 4; v < last; v++) {
    let width = 0;
    for (let u = 0; u < columns; u++) width += filled[v * columns + u] === 2 ? 1 : 0;
    narrowest = Math.min(narrowest, width * PIXEL);
  }
  let joined = 0;
  for (const i of drop) {
    const u = Math.floor((particles[i * 4]! + HALF_WIDTH) / PIXEL);
    const v = Math.floor((top - particles[i * 4 + 1]!) / PIXEL);
    if (u >= 0 && u < columns && v >= 0 && v < rows && filled[v * columns + u] === 2) joined++;
  }
  return { length, narrowest: Number.isFinite(narrowest) ? narrowest : 0, held: joined / Math.max(1, drop.length) };
}
