// Outlines of surfaces: the same mesh a second time, inside out and pushed outward by the width of the line on the screen.
// Only a ring around the surface stays visible, also where one part of the object lies in front of another. The ring is
// part of the scene, so it is as smooth as every other edge.

import { BackSide, BufferAttribute, DoubleSide, MeshBasicNodeMaterial, NodeMaterial, type BufferGeometry, type Node } from 'three/webgpu';
import {
  attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dot, float, length, max, normalize, positionLocal, screenSize, smoothstep,
  texture, varying, vec3, vec4,
} from 'three/tsl';
import type { FabricType } from '../../contracts/settings';
import type { FabricOutputs } from '../../contracts/simulation';
import type { Openness } from '../scene/object';
import type { ToonLook } from './look';

/** What the alpha of the base layer holds in the drawn style: 0 for the backdrop, this for a line, and more for the object. */
export const LINE = 1;

/** The place on the screen with the depth of a place farther away. Moving the place itself would shrink it towards the middle of the screen. */
export function setBack(world: Node<'vec3'>, back: number): Node<'vec4'> {
  const seen = cameraViewMatrix.mul(vec4(world, 1)).toVar();
  const place = cameraProjectionMatrix.mul(seen).toVar();
  const behind = cameraProjectionMatrix.mul(seen.sub(vec4(0, 0, back, 0))).toVar();
  return vec4(place.xy, behind.z.div(behind.w).mul(place.w), place.w);
}

/** The place on the screen, moved along the normal by the width of the line. Pens press harder on the side away from the light. */
function pushed(look: ToonLook, position: Node<'vec3'>, normal: Node<'vec3'>, back = 0): Node<'vec4'> {
  const place = setBack(position, back).toVar();
  const across = cameraViewMatrix.mul(vec4(normal, 0)).xy.toVar();
  const way = across.div(max(length(across), 1e-5));
  const shaded = smoothstep(0.3, -0.7, dot(normal, look.toLight)).mul(0.35).add(0.9);
  return vec4(place.xy.add(way.mul(look.line.mul(shaded).mul(2)).div(screenSize).mul(place.w)), place.zw);
}

/** Around the object. The geometry needs the attribute of `closeSeams`. */
export function hullMaterial(look: ToonLook): NodeMaterial {
  const material = new MeshBasicNodeMaterial({ side: BackSide });
  material.name = 'object-outline';
  // A little farther away, or it shows through in dots where the surface is seen from the side, and in the line of the fabric.
  material.vertexNode = pushed(look, positionLocal, attribute('outward', 'vec3'), 0.09);
  material.outputNode = vec4(look.ink, LINE);
  return material;
}

/** These are drawn as surfaces with a line around them. A net is drawn as threads, and needs one only where it stands away from the object. */
export const isClosed = (type: FabricType) => type === 'latex' || type === 'nylon' || type === 'knit';

/** Around cloth. */
export function clothHullMaterial(look: ToonLook, type: FabricType, fabric: FabricOutputs, openness: Openness): NodeMaterial {
  const material = new MeshBasicNodeMaterial({ side: DoubleSide });
  material.name = `fabric-${type}-outline`;
  const normal = attribute('normal', 'vec4').xyz;
  material.vertexNode = pushed(look, positionLocal, normal);
  const away = varying(openness.distance(positionLocal));
  const slant = varying(dot(normalize(normal), normalize(cameraPosition.sub(positionLocal))));
  const alive = texture(fabric.cellMap, attribute('gridUv', 'vec2')).r;
  // It ends before the cloth is cut (`cutAt` in cloth.ts), or black patches would hang in the gap of a tear.
  const ends = isClosed(type) ? 0.99 : 0.6;
  // Seen through thin cloth that stands away, the inside of the far wall must not turn black. Elsewhere the front hides it.
  const deepest = type === 'latex' || type === 'knit' ? float(-1) : away.lessThan(0.03).select(-1, -0.4);
  material.maskNode = away.greaterThan(isClosed(type) ? -1 : 0.03).and(slant.lessThan(0.02)).and(slant.greaterThanEqual(deepest)).and(alive.greaterThan(ends)).and(look.line.greaterThan(0.05));
  material.outputNode = vec4(look.ink, 1);
  return material;
}

/** Corners at the same place get one common direction, so that the line stays closed at a hard edge. Tells whether there is one. */
export function closeSeams(geometry: BufferGeometry): boolean {
  if (geometry.hasAttribute('outward')) return geometry.userData.hard as boolean;
  const [position, normal] = [geometry.getAttribute('position'), geometry.getAttribute('normal')];
  const sums = new Map<string, [number, number, number]>();
  const keys: string[] = [];
  for (let i = 0; i < position.count; i++) {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].map((value) => Math.round(value * 1e4)).join();
    keys.push(key);
    const sum = sums.get(key) ?? [0, 0, 0];
    sum[0] += normal.getX(i);
    sum[1] += normal.getY(i);
    sum[2] += normal.getZ(i);
    sums.set(key, sum);
  }
  const outward = new Float32Array(position.count * 3);
  let hard = false;
  keys.forEach((key, i) => {
    const sum = sums.get(key)!;
    const size = Math.hypot(...sum) || 1;
    sum.forEach((value, k) => (outward[i * 3 + k] = value / size));
    if ((normal.getX(i) * sum[0] + normal.getY(i) * sum[1] + normal.getZ(i) * sum[2]) / size < 0.95) hard = true;
  });
  geometry.setAttribute('outward', new BufferAttribute(outward, 3));
  geometry.userData.hard = hard;
  return hard;
}

/** What the alpha of the object starts at: so much more than a line that any mixture with one shows. */
export const SOLID = 8;
/** One number for the direction of a surface, so that a crease shows as a jump. The six sides of a box are equally far apart. See `objectLines`. */
export const directionCode = (normal: Node<'vec3'>): Node<'float'> => dot(normal, vec3(1, 0.2, 0.6)).mul(0.5).add(SOLID + 0.6);
