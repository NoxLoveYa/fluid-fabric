// Lines that are found in the finished layers: creases of the object, and a heavier line where it stands against the backdrop.

import type { Node, Texture } from 'three/webgpu';
import { If, float, ivec2, max, min, screenCoordinate, screenUV, smoothstep, texture, vec2 } from 'three/tsl';
import { LINE, SOLID } from './hull';
import type { ToonLook } from './look';

type Float = Node<'float'>;
export const around = (count: number, turn = 0): (readonly [number, number])[] => Array.from({ length: count }, (_, k) => {
  const angle = ((k + turn) / count) * 2 * Math.PI;
  return [Math.cos(angle), Math.sin(angle)] as const;
});

/** How much of the pixel is line, from the alpha of the base layer. See `directionCode`. */
export function objectLines(look: ToonLook, base: Texture, picture: Node<'vec2'>): Float {
  const at = (x: number, y: number, reach: Float) => texture(base, screenUV.add(vec2(x, y).mul(reach).div(picture))).level(float(0)).a;
  const pixel = ivec2(screenCoordinate.xy);
  const here = texture(base).load(pixel).a.toVar();
  // The line gets heavier towards the backdrop only. Towards the object it ends with the share of the object in the pixel.
  // An edge has only as many steps as the layer has samples, and hops from one to the next when the view turns. The average
  // of a ring has many more, so the line glides.
  const ring = around(8).map(([x, y]) => min(at(x, y, look.line.mul(0.3).add(0.6)), LINE));
  const beside = ring.reduce<Float>((a, b) => a.add(b), min(here, LINE)).div(9);
  const silhouette = smoothstep(0, 0.62, beside).mul(here.sub(SOLID).div(LINE - SOLID).clamp(0, 1));

  const crease = float(0).toVar();
  If(look.creases.greaterThan(0), () => {
    const taps = around(8, 0.5).map(([x, y]) => at(x, y, look.line.mul(0.45).max(0.5)).toVar());
    const jump = [0, 1, 2, 3].map((k) => taps[k]!.sub(taps[k + 4]!).abs()).reduce<Float>((a, b) => max(a, b), float(0));
    // Next to a line or the backdrop the numbers mix, which is no crease. Single texels show that better than smooth samples.
    const far = look.line.mul(0.45).add(1.5);
    const least = around(8).map(([x, y]) => texture(base).load(pixel.add(ivec2(vec2(x, y).mul(far).round()))).a).reduce<Float>((a, b) => min(a, b), here);
    crease.assign(smoothstep(0.1, 0.17, jump).mul(least.greaterThanEqual(SOLID - 0.01).select(1, 0)));
  });
  return max(silhouette, crease).mul(smoothstep(0, 0.5, look.line));
}
