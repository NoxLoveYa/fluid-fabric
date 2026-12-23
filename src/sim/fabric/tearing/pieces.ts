// Which pieces of torn fabric nothing holds any more.

/** Bits of the word of fabricState per vertex, as in shaders/params.wgsl. */
export const STATE_BITS = { alongU: 1, alongV: 2, dead: 64, open: 128, free: 0x1000000 } as const;

/** A piece of a closed tube with fewer of the vertices than this is not held by its anchors. */
const SMALL = 0.25;

export interface PieceGrid {
  readonly cells: readonly [number, number];
  readonly rows: number;
  readonly closedV: boolean;
}

/**
 * 1 for each vertex of a piece that is cut free, or null when there is none that is not free already. On an open grid a
 * piece is held by a hem; a closed tube has none, and there the large pieces stay where their anchors hold them.
 */
export function freePieces(state: Uint32Array, { cells: [around], rows, closedV }: PieceGrid): Uint32Array<ArrayBuffer> | null {
  const count = around * rows;
  const parent = new Int32Array(count).map((_, v) => v);
  const find = (v: number) => {
    while (parent[v] !== v) v = parent[v] = parent[parent[v]!]!;
    return v;
  };
  const join = (a: number, b: number) => {
    parent[find(a)] = find(b);
  };
  for (let v = 0; v < count; v++) {
    const i = v % around;
    const j = Math.floor(v / around);
    if (!(state[v]! & STATE_BITS.alongU)) join(v, j * around + ((i + 1) % around));
    if (!(state[v]! & STATE_BITS.alongV) && (closedV || j < rows - 1)) join(v, ((j + 1) % rows) * around + i);
  }

  const size = new Uint32Array(count);
  const hemmed = new Uint8Array(count);
  for (let v = 0; v < count; v++) {
    const root = find(v);
    size[root]!++;
    if (!closedV && (v < around || v >= count - around)) hemmed[root] = 1;
  }

  const free = new Uint32Array(count);
  let news = false;
  for (let v = 0; v < count; v++) {
    const root = find(v);
    if (closedV ? size[root]! >= SMALL * count : hemmed[root]) continue;
    free[v] = 1;
    news ||= !(state[v]! & STATE_BITS.free);
  }
  return news ? free : null;
}
