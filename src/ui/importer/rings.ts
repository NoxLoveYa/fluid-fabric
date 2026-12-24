// Rings of the sleeve around a model, for the preview: where a band of stretched fabric would lie at a few places along the
// axis. It is not the fabric of the simulation, only the way it runs.

import type { ObjectMeshData } from '../../contracts/geometry';

const RINGS = 12;
/** Points around a ring. */
const AROUND = 96;
/** Points around the cross-section of the band. */
const ACROSS = 10;
/** Distance of the middle of the band from the model, and half of its thickness and of its width. */
const AWAY = 0.012;
const THICK = 0.0045;
const WIDE = 0.013;
/** Share of the length that stays free at each end, so that the last ring still has something to hold on to. */
const END = 0.04;

export interface Ring {
  /** The middle of the ring, which the vertices are relative to. */
  readonly centre: readonly [number, number, number];
  readonly positions: Float32Array;
  readonly normals: Float32Array;
}
/** The same for every ring. */
export const RING_INDEX = new Uint16Array(Array.from({ length: AROUND * ACROSS }, (_, n) => {
  const [i, j] = [Math.floor(n / ACROSS), n % ACROSS];
  const [a, b] = [n, i * ACROSS + ((j + 1) % ACROSS)];
  const [c, d] = [((i + 1) % AROUND) * ACROSS + j, ((i + 1) % AROUND) * ACROSS + ((j + 1) % ACROSS)];
  return [a, c, d, a, d, b];
}).flat());

/** In order along the axis. A place where the model has a gap gets none. */
export function sleeveRings({ positions, indices, topology }: ObjectMeshData): Ring[] {
  if (topology.kind !== 'sleeve') return [];
  const axis = 'xyz'.indexOf(topology.axis);
  const [first, second] = [(axis + 1) % 3, (axis + 2) % 3];
  let [low, high] = [Infinity, -Infinity];
  for (let i = axis; i < positions.length; i += 3) {
    low = Math.min(low, positions[i]!);
    high = Math.max(high, positions[i]!);
  }
  const from = low + (high - low) * END;
  const step = ((high - low) * (1 - 2 * END)) / (RINGS - 1);
  /** For each place, the points where the edges of the model cross it, two numbers each. */
  const crossings: number[][] = Array.from({ length: RINGS }, () => []);
  for (let t = 0; t < indices.length; t++) {
    let p = indices[t]! * 3;
    let q = indices[t % 3 === 2 ? t - 2 : t + 1]! * 3;
    if (positions[p + axis]! > positions[q + axis]!) [p, q] = [q, p];
    const [a, b] = [positions[p + axis]!, positions[q + axis]!];
    if (a === b) continue;
    for (let n = Math.max(0, Math.ceil((a - from) / step)); n < RINGS && from + n * step <= b; n++) {
      const share = (from + n * step - a) / (b - a);
      crossings[n]!.push(
        positions[p + first]! + (positions[q + first]! - positions[p + first]!) * share,
        positions[p + second]! + (positions[q + second]! - positions[p + second]!) * share,
      );
    }
  }
  return crossings.flatMap((points, n) => (points.length < 6 ? [] : [band(points, from + n * step, [axis, first, second])]));
}

/**
 * A stretched band touches only the farthest point in each direction, and spans everything between. The farthest point moved
 * outward by a fixed distance gives a rounded corner by itself, and the direction is the normal of the band there.
 */
function band(points: readonly number[], at: number, [axis, first, second]: readonly [number, number, number]): Ring {
  const path = Array.from({ length: AROUND }, (_, i) => {
    const angle = (i / AROUND) * 2 * Math.PI;
    const [x, y] = [Math.cos(angle), Math.sin(angle)];
    let [best, far] = [0, -Infinity];
    for (let k = 0; k < points.length; k += 2) {
      const reach = points[k]! * x + points[k + 1]! * y;
      if (reach > far) [best, far] = [k, reach];
    }
    return { x, y, u: points[best]!, v: points[best + 1]! };
  });
  const middle = (pick: (point: (typeof path)[number]) => number) => {
    const values = path.map(pick);
    return (Math.min(...values) + Math.max(...values)) / 2;
  };
  const [u, v] = [middle((point) => point.u), middle((point) => point.v)];
  const positions = new Float32Array(AROUND * ACROSS * 3);
  const normals = new Float32Array(AROUND * ACROSS * 3);
  path.forEach((point, i) => {
    for (let j = 0; j < ACROSS; j++) {
      const angle = (j / ACROSS) * 2 * Math.PI;
      const [out, along] = [Math.cos(angle), Math.sin(angle)];
      const to = (i * ACROSS + j) * 3;
      const reach = AWAY + THICK * out;
      positions[to + axis] = WIDE * along;
      positions[to + first] = point.u - u + point.x * reach;
      positions[to + second] = point.v - v + point.y * reach;
      const length = Math.hypot(out / THICK, along / WIDE);
      normals[to + axis] = along / WIDE / length;
      normals[to + first] = (point.x * out) / THICK / length;
      normals[to + second] = (point.y * out) / THICK / length;
    }
  });
  const centre: [number, number, number] = [0, 0, 0];
  [centre[axis], centre[first], centre[second]] = [at, u, v];
  return { centre, positions, normals };
}
