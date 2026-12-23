// The materials of the fabric: its two sides and the fine shadow that it throws on the object. Loose threads are in threads.ts.

import { BackSide, Color, FrontSide, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, type Material, type Node } from 'three/webgpu';
import {
  attribute, bool, cameraPosition, cameraViewMatrix, dFdx, dFdy, dot, float, max, mix, normalize, output, positionLocal, positionWorld, smoothstep, texture,
  varying, vec2, vec3, vec4,
} from 'three/tsl';
import type { FabricType } from '../../contracts/settings';
import type { FabricOutputs } from '../../contracts/simulation';
import type { Openness } from '../scene/object';
import type { FabricLook } from './look';
import { drawnClothMaterial, drawnThreadMaterial } from '../toon/cloth';
import { clothHullMaterial } from '../toon/hull';
import type { ToonLook } from '../toon/look';
import { clothFrame, fabricSurface, weaveAt, type FabricMaps } from './surface';
import { ribbon, type Neighbours } from './threads';
import { threadHalfWidth } from './weave';

/** Distance between the resting fabric and the object. */
const GAP = 0.012;
/** How far a torn edge bends away from the object. */
const CURL = 0.028;
/** Cloth this far from the object counts as lifted, and throws its shadow through the shadow map: from, to. */
const LIFTED = [0.022, 0.042] as const;

const toView = (direction: Node<'vec3'>) => normalize(cameraViewMatrix.transformDirection(direction));

/** The torn rim bends up, which the simulation only marks. */
function curled(): Node<'vec3'> {
  const curl = attribute('tangent', 'vec4').w;
  return positionLocal.add(attribute('normal', 'vec4').xyz.mul(curl.mul(curl).mul(CURL)));
}

const lifted = (openness: Openness) => varying(smoothstep(LIFTED[0], LIFTED[1], openness.distance(positionLocal)));

export function clothMaterial(look: FabricLook, type: FabricType, maps: FabricMaps, openness: Openness, front: boolean): MeshPhysicalNodeMaterial {
  const material = new MeshPhysicalNodeMaterial({ side: front ? FrontSide : BackSide, transparent: true, premultipliedAlpha: true });
  material.name = `fabric-${type}-${front ? 'front' : 'back'}`;
  material.userData.cloth = true;
  const surface = fabricSurface(look, type, maps, front);
  const normal = toView(surface.normal);
  material.positionNode = curled();
  material.colorNode = vec4(surface.color, 1);
  material.maskNode = surface.cover.greaterThan(0.012);
  material.roughnessNode = surface.roughness;
  material.metalnessNode = float(0);
  material.normalNode = normal;
  const open = openness.diffuse(positionWorld, surface.facing).toVar();
  material.aoNode = open.mul(surface.occlusion);
  if (type === 'latex') {
    const mirrored = normalize(positionWorld.sub(cameraPosition)).reflect(surface.facing);
    const free = openness.toward(positionWorld, surface.facing, mirrored).toVar();
    material.specularIntensityNode = free;
    material.clearcoatNode = free.mul(look.sheen.mul(0.75).add(0.25));
    material.clearcoatRoughnessNode = float(0.045);
    material.clearcoatNormalNode = normal;
  } else {
    material.specularIntensityNode = surface.specular.mul(open.mul(0.7).add(0.3));
    material.sheenNode = mix(look.color, new Color(1, 1, 1), 0.55).mul(surface.fuzz);
    material.sheenRoughnessNode = surface.fuzzRoughness;
  }
  // A clear film shows its highlights at full strength, although it hides little.
  const gleam = smoothstep(0.25, 1.4, dot(output.rgb.sub(surface.color), vec3(1 / 3))).mul(surface.wet);
  const alpha = max(surface.cover, gleam).toVar();
  material.outputNode = vec4(output.rgb.mul(alpha), alpha);
  // Resting cloth is so close to the object that the shadow map cannot see the gap. That shadow has its own material.
  if (front) material.maskShadowNode = surface.cover.greaterThan(0.4).and(lifted(openness).greaterThan(0.1));
  return material;
}

/** Darkens the object where resting threads take its light, by looking up the weave where the light came through. */
export function contactMaterial(look: FabricLook, type: FabricType, fabric: FabricOutputs, openness: Openness): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ transparent: true, premultipliedAlpha: true, depthWrite: false });
  material.name = `fabric-${type}-contact`;
  const { at, outward, tangentU, tangentV, strainU, strainV, uv } = clothFrame(look);
  const view = normalize(cameraPosition.sub(positionWorld));
  const toEye = dot(outward, view).toVar();
  const toSun = dot(outward, look.toLight).toVar();
  const loose = lifted(openness);
  const step = look.toLight.div(max(toSun, 0.45)).mul(smoothstep(-0.1, 0.25, toSun)).sub(view.div(max(toEye, 0.4))).mul(GAP);
  const size = look.worldSize.div(look.cells);
  const moved = vec2(dot(step, tangentU).div(strainU), dot(step, tangentV).div(strainV)).div(size);
  const halfWidth = threadHalfWidth(look.thickness, strainU, strainV);
  const blur = float(0.0022).div(look.netSize);
  const weave = weaveAt(look, type, at.add(moved), dFdx(at), dFdy(at), halfWidth, blur);
  const key = smoothstep(0, 0.35, toSun).mul(look.keyShare);
  const strength = key.mul(0.62).add(0.2);
  const alive = smoothstep(0.35, 0.75, texture(fabric.cellMap, uv).r);
  const body = look.sheerness.mul(0.8).oneMinus();
  const dark = weave.cover.mul(strength).mul(body).mul(alive).mul(loose.oneMinus()).mul(smoothstep(0.02, 0.2, toEye));
  material.colorNode = vec4(0, 0, 0, 1);
  material.outputNode = vec4(0, 0, 0, dark);
  return material;
}

/** The same four for the drawn style. The fine shadow gives way to the line around lifted cloth. */
export function drawnMaterials(look: FabricLook, toon: ToonLook, type: FabricType, maps: FabricMaps, neighbours: Neighbours, openness: Openness): Record<'back' | 'front' | 'contact' | 'loose', Material> {
  const cloth = (front: boolean) => {
    const material = drawnClothMaterial(look, toon, type, maps, openness, front);
    material.positionNode = tight(openness);
    // Through the shadow map a net would only leave crumbs next to the clean shadow of the object.
    if (front) material.maskShadowNode = type === 'fishnet' || type === 'lace' ? bool(false) : clothMaterial(look, type, maps, openness, true).maskShadowNode;
    return material;
  };
  return {
    back: cloth(false), front: cloth(true), contact: clothHullMaterial(toon, type, maps.fabric, openness),
    loose: drawnThreadMaterial(look, toon, ribbon(look, type, neighbours)),
  };
}

/** Resting cloth moves so close to the object that its threads end inside the outline and not beside it. */
function tight(openness: Openness): Node<'vec3'> {
  const outward = attribute('normal', 'vec4').xyz;
  return curled().sub(outward.mul(smoothstep(0.032, 0.014, openness.distance(positionLocal)).mul(GAP - 0.0045)));
}
