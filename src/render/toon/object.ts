// The object as a drawing: flat tones, hard highlights and a rim light.

import { FrontSide, type Node, type NodeMaterial } from 'three/webgpu';
import { cameraPosition, dot, max, mix, normalize, normalWorld, output, positionWorld, smoothstep, vec3, vec4 } from 'three/tsl';
import type { Openness } from '../scene/object';
import { KeyLitMaterial } from '../scene/keyLit';
import { directionCode } from './hull';
import { arrives, crisp, glint, highlight, lifted, stepsDown, toned, turnedTo, type ToonLook } from './look';

type Float = Node<'float'>;
export interface PaintedSurface {
  readonly color: Node<'vec3'>;
  readonly roughness: Float;
  readonly metalness: Float;
  readonly clearcoat: Float;
  /** Share of the surface that wet fluid covers. */
  readonly wet: Float;
}

export function drawnObjectMaterial(look: ToonLook, surface: PaintedSurface, openness: Openness): NodeMaterial {
  const material = new KeyLitMaterial((keyLight) => {
    const normal = normalize(normalWorld).toVar();
    const toEye = normalize(cameraPosition.sub(positionWorld)).toVar();
    const open = openness.diffuse(positionWorld, normal).toVar();
    const turned = turnedTo(look, normal).sub(open.oneMinus().mul(0.16)).toVar();
    const down = stepsDown(look, turned, arrives(look, keyLight)).toVar();
    const painted = toned(look, surface.color, down);

    // Metal is drawn as what it mirrors: a bright sky, a dark horizon and a lighter floor, with hard borders.
    const mirrored = toEye.negate().reflect(normal).toVar();
    const height = mirrored.y.add(dot(mirrored.xz, look.toLight.xz).mul(0.35)).toVar();
    const band = (from: number, to: number) => crisp(height, from).mul(crisp(height, to).oneMinus());
    const steel = toned(look, surface.color, mix(mix(1.1, 2.4, band(-0.3, 0.12)), 0, crisp(height, 0.12)).add(down.mul(0.25)) as Float)
      .add(vec3(0.75).mul(band(0.42, 0.62).add(band(0.7, 0.74)).min(1)));
    const body = mix(painted, steel, smoothstep(0.35, 0.65, surface.metalness)).toVar();

    const facing = dot(normal, toEye).clamp(0, 1);
    const away = smoothstep(0.35, -0.15, dot(normal, look.toLight));
    const rim = crisp(facing.oneMinus().mul(away.mul(0.45).add(0.55)), 0.66).mul(crisp(normal.y, -0.35));
    const glossy = max(surface.clearcoat, max(surface.wet, surface.roughness.oneMinus().mul(0.9))).toVar();
    const shine = highlight(look, normal, toEye, glossy).mul(crisp(glossy, 0.3)).mul(crisp(down, 0.2).oneMinus());
    return mix(mix(body, lifted(surface.color, 0.55).mul(look.rim), rim.mul(0.85)), glint(shine), shine) as Node<'vec3'>;
  }, FrontSide);
  material.name = 'object-drawn';
  material.userData.drawn = true;
  // The alpha tells the composite where creases are.
  material.outputNode = vec4(output.rgb, directionCode(normalWorld));
  return material;
}
