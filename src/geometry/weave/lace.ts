// Floral lace: a fine hexagonal tulle ground, a large rosette in the middle of the repeat, small blossoms at its
// corners, curved stems with leaves between them, and a scalloped cord with picots.

import { WEAVE_TILE_SIZE } from '../../contracts/weave';
import { FINENESS } from '../../contracts/weave';
import { curve, ThreadField, type ThreadPoint } from './threadField';

/** The net looks thinner than the cords of the motifs by this distance. */
const NET_OFFSET = 0.005;
const TAU = 2 * Math.PI;

/** A filled shape whose outline is a cord. `radius` is its outline around the centre. */
interface Bloom {
  readonly centre: readonly [number, number];
  readonly radius: (angle: number) => number;
}

const petals = (centre: readonly [number, number], size: number, count: number, turn = 0): Bloom => ({
  centre,
  radius: (angle) => size * (0.52 + 0.48 * Math.sqrt(Math.abs(Math.cos((count / 2) * (angle - turn))))),
});

const ROSETTE = petals([0.5, 0.5], 0.27, 6, Math.PI / 2);
const BLOSSOM = petals([0, 0], 0.13, 4, Math.PI / 4);
/** Open holes: the eye of each flower and a ring of eyelets around the eye of the rosette. */
const HOLES: readonly (readonly [number, number, number])[] = [
  [0.5, 0.5, 0.04], [0, 0, 0.03],
  ...Array.from({ length: 6 }, (_, i) => {
    const angle = Math.PI / 2 + (i * TAU) / 6;
    return [0.5 + 0.11 * Math.cos(angle), 0.5 + 0.11 * Math.sin(angle), 0.024] as const;
  }),
];

export function lace(): Uint8Array {
  const field = new ThreadField(FINENESS.lace);
  const ring = (u: number, v: number, radius: (angle: number) => number, height: number, offset = 0) =>
    field.thread(curve((s) => {
      const r = radius(s * TAU);
      return [u + r * Math.cos(s * TAU), v + r * Math.sin(s * TAU), height];
      // Enough segments for the size of the ring, as every segment costs time.
    }, Math.ceil(16 + 600 * radius(0))), offset);

  for (const { centre: [u, v], radius } of [ROSETTE, BLOSSOM]) ring(u, v, radius, 1, -0.008);
  for (const [u, v, r] of HOLES) ring(u, v, () => r, 0.85);
  ring(0.5, 0.5, () => 0.072, 0.9);
  // A second row of petals inside the first.
  ring(0.5, 0.5, petals([0.5, 0.5], 0.2, 6, Math.PI / 2).radius, 0.85, 0.002);
  // Veins of the rosette petals.
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI / 2 + ((i + 0.5) * TAU) / 6 - TAU / 12;
    field.thread(curve((t) => {
      const r = 0.145 + 0.085 * t;
      return [0.5 + r * Math.cos(angle), 0.5 + r * Math.sin(angle), 0.8];
    }, 4));
  }

  // Stems from the corners toward the rosette, each with two leaves.
  const leaves: ThreadPoint[][] = [];
  for (const [su, sv] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
    const stem = (t: number): ThreadPoint => {
      const along = 0.07 + 0.25 * t;
      const sway = 0.035 * Math.sin(Math.PI * t) * su * sv;
      return [0.5 + su * (-0.5 + along + sway), 0.5 + sv * (-0.5 + along - sway), 0.9];
    };
    field.thread(curve(stem, 24), -0.004);
    const [u, v] = stem(0.55);
    for (const side of [-1, 1]) {
      // A leaf points away from the stem at a right angle, slightly forward.
      const du = su * (0.45 + 0.55 * side);
      const dv = sv * (0.45 - 0.55 * side);
      const length = Math.hypot(du, dv);
      const edge = (half: number) => curve((t): ThreadPoint => {
        const out = 0.125 * t;
        const wide = half * 0.038 * Math.sin(Math.PI * t);
        return [u + (du * out - dv * wide) / length, v + (dv * out + du * wide) / length, 1];
      }, 24);
      leaves.push([...edge(1), ...edge(-1).reverse()]);
      field.thread(edge(0), 0.004);
    }
  }
  for (const outline of leaves) field.thread(outline, -0.003);

  // Two scallops per repeat along the edge between one row of rosettes and the next, with picots on their outside.
  const scallop = (u: number) => 0.015 + 0.11 * Math.abs(Math.sin(TAU * u));
  for (const side of [1, -1]) field.thread(curve((u) => [u, side * scallop(u), 0.9], 128), -0.006);
  for (let i = 0; i < 16; i++) {
    const u = (i + 0.5) / 16;
    for (const side of [1, -1]) ring(u, side * (scallop(u) + 0.022), () => 0.009, 0.9, -0.004);
  }

  const fill = motifs(leaves);
  // Inside a motif, only the cords stand high.
  for (let i = 0; i < fill.length; i++) if (fill[i] && field.distance[i]! > 0.011) field.height[i] = 0.3;
  net(field);
  return field.encode(fill);
}

/** 1 for every texel inside a flower or a leaf. */
function motifs(leaves: readonly ThreadPoint[][]): Uint8Array {
  const size = WEAVE_TILE_SIZE;
  const fill = new Uint8Array(size * size);
  const near = (d: number) => d - Math.round(d);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const inBloom = [ROSETTE, BLOSSOM].some(({ centre, radius }) => {
        const du = near(u - centre[0]);
        const dv = near(v - centre[1]);
        return Math.hypot(du, dv) < radius(Math.atan2(dv, du));
      });
      const inHole = HOLES.some(([hu, hv, r]) => Math.hypot(near(u - hu), near(v - hv)) < r);
      const inLeaf = leaves.some((outline) => contains(outline, outline[0]![0] + near(u - outline[0]![0]), outline[0]![1] + near(v - outline[0]![1])));
      if ((inBloom || inLeaf) && !inHole) fill[y * size + x] = 1;
    }
  }
  return fill;
}

function contains(polygon: readonly ThreadPoint[], u: number, v: number): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [au, av] = polygon[i]!;
    const [bu, bv] = polygon[j]!;
    if (av > v !== bv > v && u < au + ((v - av) / (bv - av)) * (bu - au)) inside = !inside;
  }
  return inside;
}

/** The tulle ground: the edges of the cells around a staggered grid of points, four to a repeat. */
function net(field: ThreadField): void {
  const cells = 6;
  const rows = 8;
  const centre = (i: number, j: number) => [(i + (j & 1) / 2) / cells, j / rows] as const;
  // Each cell is a hexagon; its lower half and right side are enough to cover every edge once it repeats.
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cells; i++) {
      const [u, v] = centre(i, j);
      const half = 0.5 / cells;
      const tall = 1 / rows;
      const corners: ThreadPoint[] = [
        [u + half, v + tall / 3, 0.25], [u, v + (2 * tall) / 3, 0.25], [u - half, v + tall / 3, 0.25],
        [u - half, v - tall / 3, 0.25],
      ];
      field.thread(corners, NET_OFFSET);
    }
  }
}
