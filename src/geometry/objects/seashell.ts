// A conch. One outline winds around the axis and grows by the same factor on every turn, which is how a shell grows.
// It carries knobs on its shoulder and fine cords around it, and ends in a flared lip with the opening behind it.

import { CatmullRomCurve3, MathUtils, Vector3 } from 'three';
import type { ObjectMeshData } from '../../contracts/geometry';
import { loft } from '../mesh/mesh';
import type { Vec3 } from '../mesh/vec3';
import { sleeveObject } from './revolve';

const { smoothstep } = MathUtils;

/**
 * The outline of the last turn: distance from the axis, height below the top, and how much it belongs to the canal at the
 * foot. The canal stays in place on the last turn instead of growing. The outline starts at the seam, runs down the
 * outside to the foot and comes back up along the axis.
 */
const OUTLINE: readonly Vec3[] = [
  [0.32, -0.46, 0], [0.44, -0.505, 0], [0.545, -0.595, 0], [0.605, -0.735, 0], [0.595, -0.91, 0.03], [0.505, -1.1, 0.15],
  [0.355, -1.29, 0.4], [0.225, -1.49, 0.8], [0.165, -1.7, 1], [0.14, -1.87, 1], [0.085, -1.93, 1],
  [0.03, -1.86, 1], [0.02, -1.6, 0.9], [0.05, -1.25, 0.45], [0.1, -0.95, 0.15], [0.17, -0.7, 0], [0.25, -0.53, 0],
];
/** The part of the outline, in points, that is the outside of the shell. */
const OUTSIDE = 10;
/** The middle of the hollow in the turn and in its canal. The wall gets thicker toward it. */
const HOLLOW = [0.33, -0.93] as const;
const CANAL = [0.09, -1.7] as const;
/** Growth in one turn. */
const GROWTH = 1.58;
const TURNS = 5.25;
const SIDES = 68;
const STEPS = 72;
const KNOBS = 8;
/** The heading of the lip, in radians from the right toward the camera, and how far the shell leans to the left. */
const LIP = 0.1;
const LEAN = 0.07;

/** The rolled edge of the lip: turns past its end, and how far it is drawn toward the hollow. */
const ROLL: readonly (readonly [number, number])[] = [
  [0.004, -0.045], [0.012, -0.075], [0.021, -0.06], [0.028, -0.01], [0.031, 0.06], [0.03, 0.14], [0.025, 0.22], [0.016, 0.28], [0.005, 0.32],
];

export function buildSeashell(): ObjectMeshData {
  const curve = new CatmullRomCurve3(OUTLINE.map((point) => new Vector3(...point)), true);
  // Most of the points go to the outside.
  const outline = Array.from({ length: SIDES }, (_, i) => {
    const s = i / SIDES;
    const at = s < 0.78 ? (s / 0.78) * OUTSIDE : OUTSIDE + ((s - 0.78) / 0.22) * (OUTLINE.length - OUTSIDE);
    const { x, y, z } = curve.getPoint(at / OUTLINE.length);
    return { at, r: x, y, canal: z };
  });

  /** One ring, at so many turns from the lip. `inset` from 0 to 1 draws it toward the hollow. */
  const ring = (turn: number, inset: number, inside = false): Vec3[] => {
    const size = GROWTH ** turn;
    const foot = GROWTH ** Math.min(0, turn + 1);
    const heading = LIP + turn * 2 * Math.PI;
    const knob = inside ? 0 : (0.5 + 0.5 * Math.cos((turn + 0.09) * 2 * Math.PI * KNOBS)) ** 1.5 * (1 - smoothstep(turn, -0.1, -0.02));
    const flare = smoothstep(turn, -0.27, 0.01) ** 1.6;
    return outline.map(({ at, r, y, canal }): Vec3 => {
      const shoulder = Math.exp(-(((at - 2.75) / 0.9) ** 2));
      const wing = smoothstep(at, 0.3, 3.6) * (1 - smoothstep(at, 4.2, 9.5));
      const cords = inside ? 0 : 0.0045 * Math.cos(at * 2 * Math.PI * 1.25) * smoothstep(at, 3.2, 4.5) * (1 - smoothstep(at, 8, 9.5)) * (1 - flare);
      let radius = r + shoulder * knob * 0.09 + cords + flare * wing * 0.3;
      let height = y + shoulder * knob * 0.03 + flare * 0.14 * Math.exp(-(((at - 2.2) / 1.5) ** 2));
      // Inside, the canal soon fills up.
      const drawn = inset + (inside ? 0.6 * canal * smoothstep(-turn, 0.01, 0.12) : 0);
      radius += (HOLLOW[0] + (CANAL[0] - HOLLOW[0]) * canal - radius) * drawn;
      height += (HOLLOW[1] + (CANAL[1] - HOLLOW[1]) * canal - height) * drawn;
      // The canal of an earlier turn stays well inside the last one.
      radius *= size * (1 - 0.6 * canal * smoothstep(-turn, 1, 1.2));
      height *= size + (foot - size) * canal;
      const [x, z] = [radius * Math.cos(heading), radius * Math.sin(heading)];
      return [x * Math.cos(LEAN) + height * -Math.sin(LEAN), height * Math.cos(LEAN) + x * Math.sin(LEAN), z];
    }).reverse();
  };

  const rings = [
    ...Array.from({ length: Math.round(TURNS * STEPS) + 1 }, (_, j) => ring(j / STEPS - TURNS, 0)),
    ...ROLL.map(([turn, inset]) => ring(turn, inset, true)),
    ...Array.from({ length: 46 }, (_, j) => ring(-j / STEPS, 0.34 - 0.06 * smoothstep(j, 4, 26), true)),
  ];
  const middle = (points: readonly Vec3[]) => [0, 1, 2].map((k) => points.reduce((sum, p) => sum + p[k]! / SIDES, 0)) as Vec3;
  return sleeveObject(loft(rings, middle(rings[0]!), middle(rings[rings.length - 1]!)), 'y', 0.98);
}
