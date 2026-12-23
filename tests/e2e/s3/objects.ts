// Objects that the checks upload, since no built-in object is a flat patch or holds fluid in.

const upload = (name: string, lines: string[]) => ({ name, bytes: [...new TextEncoder().encode(lines.join('\n'))] });

const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${i & 1 ? 0.5 : -0.5} ${i & 2 ? 0.05 : -0.05} ${i & 4 ? 0.5 : -0.5}`);
const faces = ['1 3 4 2', '5 6 8 7', '1 2 6 5', '3 7 8 4', '1 5 7 3', '2 4 8 6'].map((f) => `f ${f}`);

/** A flat slab of one unit square: the flat patch of the gates, since the fluid does not meet the fabric yet. */
export const SLAB = upload('slab.obj', [...corners, ...faces]);

// The tray is one closed surface through four square rings: outer bottom, outer rim, inner rim and inner floor.
const rings = [[0.5, -0.05], [0.5, 0.45], [0.44, 0.45], [0.44, 0.05]] as const;
const square = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;

/** An open tray that keeps every particle, for timing with all of them alive. */
export const TRAY = upload('tray.obj', [
  ...rings.flatMap(([half, y]) => square.map(([x, z]) => `v ${x * half} ${y} ${z * half}`)),
  'f 1 2 3 4',
  'f 16 15 14 13',
  ...[0, 4, 8].flatMap((ring) => [0, 1, 2, 3].map((i) => {
    const [a, b] = [ring + i + 1, ring + ((i + 1) % 4) + 1];
    return `f ${a} ${a + 4} ${b + 4} ${b}`;
  })),
]);
