// The cursor ring: a thin circle in the scene, flat on the surface at the hit point, as wide as the tool.

import { Vector3, type Node } from 'three/webgpu';
import { abs, dot, Fn, fwidth, If, max, mix, screenSize, screenUV, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';
import type { PointerHit } from '../../contracts/simulation';
import type { FluidLook } from '../fluid/look';

/** Half the width of the white line and of its dark border, in pixels of a picture 1080 pixels high. */
const LINE = 0.85;
const BORDER = 2.7;
/** The rope is so thin that its ring would be a dot. In the same pixels. */
const SMALLEST = 7;
/** Seen from the side, the ring turns towards the camera until the cosine of the angle is this. */
const FLATTEST = 0.3;
/** What is left of the ring where something stands in front of it. */
const HIDDEN = 0.3;

const toEye = new Vector3();

export function createRing(look: FluidLook) {
  const centre = uniform(new Vector3());
  const normal = uniform(new Vector3(0, 1, 0));
  const radius = uniform(0);
  return {
    /** Draws over a picture as the screen shows it. `distance` is how far away the nearest surface at this pixel is. */
    over: (color: Node<'vec3'>, distance: () => Node<'float'>): Node<'vec3'> => Fn(() => {
      const result = color.toVar();
      If(radius.greaterThan(0), () => {
        const onScreen = screenUV.mul(2).sub(1).mul(vec2(1, -1)).mul(look.tangent);
        const ray = look.cameraWorld.mul(vec4(onScreen, -1, 0)).xyz.toVar();
        const across = dot(ray, normal).toVar();
        const away = dot(centre.sub(look.eye), normal).div(across).toVar();
        const from = look.eye.add(ray.mul(away)).sub(centre).length().toVar();
        const pixels = max(screenSize.y.div(1080), 1);
        const off = abs(from.sub(radius)).div(max(fwidth(from), 1e-6)).div(pixels).toVar();
        // Far away on the plane of the ring, one pixel is wider than the ring, and would draw a line there.
        If(across.lessThan(-1e-3).and(from.lessThan(radius.mul(3))).and(off.lessThan(BORDER + 1)), () => {
          const shown = mix(HIDDEN, 1, smoothstep(0.05, 0.02, away.sub(distance()))).toVar();
          result.assign(mix(result, vec3(0.05, 0.045, 0.055), smoothstep(BORDER + 0.7, LINE, off).mul(0.78).mul(shown)));
          result.assign(mix(result, vec3(1), smoothstep(LINE + 0.5, LINE - 0.5, off).mul(shown)));
        });
      });
      return result;
    })(),

    /** `height` is the height of the picture in pixels. */
    set(hit: PointerHit | null, toolRadius: number, height: number): void {
      if (!hit || toolRadius <= 0) {
        radius.value = 0;
        return;
      }
      centre.value.set(...hit.position);
      toEye.copy(look.eye.value).sub(centre.value);
      const pixel = (2 * look.tangent.value.y * toEye.length()) / height;
      radius.value = Math.max(toolRadius, SMALLEST * Math.max(1, height / 1080) * pixel);
      toEye.normalize();
      const facing = normal.value.set(...hit.normal).normalize().dot(toEye);
      if (facing >= FLATTEST) return;
      const side = normal.value.addScaledVector(toEye, -facing);
      if (side.lengthSq() < 1e-6) side.copy(toEye);
      else side.normalize().multiplyScalar(Math.sqrt(1 - FLATTEST ** 2)).addScaledVector(toEye, FLATTEST);
    },
  };
}

