// Two prints that belong to the screen and not to the paper: a dot screen and speed lines. 1 is the second colour.

import type { Node } from 'three/webgpu';
import { atan, float, floor, fract, fwidth, hash, length, max, mix, smoothstep, vec2 } from 'three/tsl';

type Float = Node<'float'>;
/** Distance between two dots, as a share of the height of the picture. */
const DOTS = 0.026;
const TURN = 0.42;
/** Where the lines point, a little above the middle. */
const FOCUS = [0, -0.02] as const;

const sharp = (value: Float): Float => {
  const wide = fwidth(value).mul(0.7).max(1e-5);
  return smoothstep(wide.negate(), wide, value);
};

/** Dots that grow from nothing at the upper left until they close at the lower right. */
export function halftone(onScreen: Node<'vec2'>, aspect: Float): Float {
  const [c, s] = [Math.cos(TURN), Math.sin(TURN)];
  const turned = vec2(onScreen.x.mul(c).add(onScreen.y.mul(s)), onScreen.y.mul(c).sub(onScreen.x.mul(s))).div(DOTS).toVar();
  // Two square grids, one in the gaps of the other. Each dot has one size, taken at its middle.
  const dots = [0, 0.5].map((shift) => {
    const cell = floor(turned.add(shift)).add(0.5).sub(shift).toVar();
    const middle = vec2(cell.x.mul(c).sub(cell.y.mul(s)), cell.y.mul(c).add(cell.x.mul(s))).mul(DOTS);
    const along = middle.x.div(aspect).mul(0.62).add(middle.y.mul(0.95)).toVar();
    const size = smoothstep(-0.22, 0.62, along).mul(0.56);
    return sharp(size.sub(length(turned.sub(cell)))).mul(smoothstep(0.02, 0.06, size));
  });
  return max(dots[0]!, dots[1]!);
}

/** Wedges of different lengths that point at the middle and leave it free. */
export function speedLines(onScreen: Node<'vec2'>, aspect: Float): Float {
  const at = onScreen.sub(vec2(...FOCUS)).toVar();
  const oval = length(at.mul(vec2(float(1.25).div(aspect.max(1)), 1))).toVar();
  const angle = atan(at.y, at.x).div(2 * Math.PI).add(0.5).toVar();
  // Sectors of two sizes, so that the rhythm is not even. The seam of the angle lies on a border of both.
  const lines = [[46, 0.36, 0.2, 3], [118, 0.47, 0.17, 17]].map(([count, start, spread, seed]) => {
    const place = angle.mul(count!).toVar();
    const index = floor(place);
    const [size, begin, off] = [0, 1, 2].map((k) => hash(index.add(seed! + k * 211)));
    const from = begin!.mul(spread!).add(start!);
    const wide = smoothstep(from, from.add(0.6), oval).mul(mix(0.12, 0.46, size!)).toVar();
    const beside = fract(place).sub(0.5).add(off!.sub(0.5).mul(0.06)).abs();
    // The derivative of the angle jumps at its seam, so the size of a pixel is worked out.
    const pixel = fwidth(oval).mul(count!).div(length(at).mul(2 * Math.PI).max(0.05)).mul(0.9);
    return smoothstep(pixel.negate(), pixel, wide.sub(beside)).mul(smoothstep(0, 0.012, wide));
  });
  return max(lines[0]!, lines[1]!);
}
