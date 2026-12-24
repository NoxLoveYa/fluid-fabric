// A plump star of five arms, as if cast in metal: soft ridges run from the middle to the tips and soft valleys to the
// corners between them.

import type { ObjectMeshData } from '../../contracts/geometry';
import { resampleLoop } from '../mesh/curve';
import { loft } from '../mesh/mesh';
import type { Vec3 } from '../mesh/vec3';
import { sleeveObject } from './revolve';

const FIFTH = (2 * Math.PI) / 5;
/** Distance from the middle to the corners between the arms, when the tips are at 1. */
const WAIST = 0.52;
/** How round the tips and the corners are. */
const TIP = 0.11;
const CORNER = 0.35;
const DEPTH = 0.42;
/** 2 makes the front as round as a cushion, and 1 brings its middle to a point. */
const PEAK = 1.45;
/** The front turns a little to the left of the default camera, in radians. */
const TURN = -0.1;

/** One over the distance of the outline. In this form a straight edge is a plain sine wave. */
function closeness(angle: number): number {
  const slope = (1 / WAIST - Math.cos(FIFTH / 2)) / Math.sin(FIFTH / 2);
  const edge = (a: number) => Math.cos(a) + slope * (Math.hypot(Math.sin(a), TIP) - TIP);
  const own = angle - FIFTH * Math.round(angle / FIFTH);
  const [a, b] = [edge(own), edge(FIFTH - Math.abs(own))];
  return (a + b - Math.hypot(a - b, CORNER)) / 2;
}

export function buildStar(rings = 88, sides = 320): ObjectMeshData {
  const outline = resampleLoop(Array.from({ length: 4000 }, (_, i): Vec3 => {
    const angle = (i / 4000) * 2 * Math.PI;
    const reach = 1 / closeness(angle);
    return [reach * Math.sin(angle), reach * Math.cos(angle), 0];
  }), sides);
  const place = (x: number, y: number, z: number): Vec3 =>
    [x * Math.cos(TURN) + z * Math.sin(TURN), y, z * Math.cos(TURN) - x * Math.sin(TURN)];
  // From the back to the front, with the outline growing and shrinking on the way.
  const loops = Array.from({ length: rings }, (_, j) => {
    const lift = ((j + 0.5) / rings - 0.5) * Math.PI;
    const size = Math.cos(lift);
    const height = DEPTH * Math.sign(lift) * Math.sqrt(1 - size ** PEAK);
    return outline.map(([x, y]) => place(-x * size, y * size, height));
  });
  return sleeveObject(loft(loops, place(0, 0, -DEPTH), place(0, 0, DEPTH)), 'y', 0.98);
}
