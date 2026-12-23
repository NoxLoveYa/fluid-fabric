// The key light: a directional light whose shadow is sharp at the contact and gets softer with the distance.

import { DirectionalLight, type Node, type Texture } from 'three/webgpu';
import { float, Fn, If, int, interleavedGradientNoise, ivec2, Loop, max, min, screenCoordinate, texture, uniform, vogelDiskSample } from 'three/tsl';
import type { GpuContext } from '../../contracts/simulation';
import { directionOf, type Rig } from './rigs';

/** The shadow map covers this distance to each side of the origin, seen from the light. */
const REACH = 1.7;
const DISTANCE = 4;
const DEPTH_RANGE = 2 * DISTANCE;
const MAP_SIZE = 2048;
const SEARCH_SAMPLES = 10;
const SAMPLES = 18;
const TURN = 2 * Math.PI;

export interface KeyLight {
  readonly light: DirectionalLight;
  /** `rotation` is the angle of the environment in degrees, `strength` the setting `light.key`. */
  set(rig: Rig, rotation: number, strength: number): void;
}

export function createKeyLight(backend: GpuContext['backend']): KeyLight {
  const light = new DirectionalLight();
  light.name = 'key';
  light.castShadow = true;
  const { shadow } = light;
  shadow.mapSize.set(MAP_SIZE, MAP_SIZE);
  Object.assign(shadow.camera, { left: -REACH, right: REACH, top: REACH, bottom: -REACH, near: 0, far: DEPTH_RANGE });
  shadow.normalBias = 0.006;
  shadow.bias = -0.0006;
  const softness = uniform(0.1);
  shadow.filterNode = ({ depthTexture, shadowCoord }) => softShadow(depthTexture, shadowCoord, softness, backend === 'webgpu');

  return {
    light,
    set({ key }, rotation, strength) {
      light.position.set(...directionOf(key.azimuth + rotation, key.elevation)).multiplyScalar(DISTANCE);
      light.color.setRGB(...key.color);
      light.intensity = strength;
      softness.value = key.softness;
    },
  };
}

/** WebGL2 cannot read the plain depth of a texture that it also compares, so there the width of the blur is fixed. */
function softShadow(depth: Texture, coord: Node<'vec3'>, softness: Node<'float'>, measured: boolean): Node<'float'> {
  return Fn(() => {
    const angle = interleavedGradientNoise(screenCoordinate.xy).mul(TURN);
    /** Penumbra in map units for one unit of depth. */
    const spread = softness.mul(DEPTH_RANGE / (2 * REACH));
    const blur = spread.mul(0.35 / DEPTH_RANGE).toVar();
    const blocked = float(1).toVar();
    if (measured) {
      const search = max(spread.mul(1.2 / DEPTH_RANGE), 4 / MAP_SIZE).toVar();
      const total = float(0).toVar();
      const found = float(0).toVar();
      Loop(SEARCH_SAMPLES, ({ i }) => {
        const at = coord.xy.add(vogelDiskSample(int(i), int(SEARCH_SAMPLES), angle).mul(search)).clamp(0, 1);
        const other = texture(depth).load(ivec2(at.mul(MAP_SIZE - 1))).r;
        If(other.lessThan(coord.z.sub(search.mul(0.06))), () => {
          total.addAssign(other);
          found.addAssign(1);
        });
      });
      blocked.assign(found);
      blur.assign(coord.z.sub(total.div(max(found, 1))).mul(spread));
    }
    const lit = float(1).toVar();
    If(blocked.greaterThan(0), () => {
      const radius = min(max(blur, 1.5 / MAP_SIZE), 0.12).toVar();
      const sum = float(0).toVar();
      Loop(SAMPLES, ({ i }) => {
        const at = coord.xy.add(vogelDiskSample(int(i), int(SAMPLES), angle).mul(radius));
        // A wide blur on a slope would shade itself, so the needed gap grows with the radius.
        sum.addAssign(texture(depth, at).compare(coord.z.sub(radius.mul(0.05))).r);
      });
      lit.assign(sum.div(SAMPLES));
    });
    return lit;
  })() as unknown as Node<'float'>;
}
