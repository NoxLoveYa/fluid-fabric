// The three materials of the fabric: its two sides, the fine shadow that it throws on the object, and loose threads.

import { BackSide, Color, DoubleSide, FrontSide, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, type Node } from 'three/webgpu';
import {
  attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, cross, dFdx, dFdy, dot, float, fwidth, length, max, min, mix,
  normalize, output, positionGeometry, positionLocal, positionWorld, screenSize, sin, smoothstep, sqrt, texture, varying, vec2, vec3,
  vec4,
} from 'three/tsl';
import type { FabricType } from '../../contracts/settings';
import type { FabricOutputs } from '../../contracts/simulation';
import type { Openness } from '../scene/object';
import { TEXTILES, type FabricLook } from './look';
import { clothFrame, fabricSurface, weaveAt, type FabricMaps } from './surface';
import { threadHalfWidth } from './weave';

/** Distance between the resting fabric and the object. */
const GAP = 0.012;
/** How far a torn edge bends away from the object. */
const CURL = 0.028;
/** How far a loose thread swings to its sides. */
const WAVE = 0.0075;
/** Cloth that is stretched to this many times its area counts as lifted from the object: from, to. */
const LIFTED = [1.5, 2.4] as const;

const toView = (direction: Node<'vec3'>) => normalize(cameraViewMatrix.transformDirection(direction));

/** The torn rim bends up, which the simulation only marks. */
function curled(): Node<'vec3'> {
  const curl = attribute('tangent', 'vec4').w;
  return positionLocal.add(attribute('normal', 'vec4').xyz.mul(curl.mul(curl).mul(CURL)));
}

/**
 * shortcut: tells lifted cloth from its stretch, so slack flaps count as resting; the shadow camera cannot see the
 * distance to the object, so upgrade when the simulation stores it per vertex.
 */
const lifted = () => smoothstep(LIFTED[0], LIFTED[1], attribute('position', 'vec4').w);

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
  if (front) material.maskShadowNode = surface.cover.greaterThan(0.4).and(varying(lifted()).greaterThan(0.1));
  return material;
}

/** Darkens the object where resting threads take its light, by looking up the weave where the light came through. */
export function contactMaterial(look: FabricLook, type: FabricType, fabric: FabricOutputs): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ transparent: true, premultipliedAlpha: true, depthWrite: false });
  material.name = `fabric-${type}-contact`;
  const { at, outward, tangentU, tangentV, strainU, strainV, uv } = clothFrame(look);
  const view = normalize(cameraPosition.sub(positionWorld));
  const toEye = dot(outward, view).toVar();
  const toSun = dot(outward, look.toLight).toVar();
  const loose = varying(lifted());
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

/** Ribbons that always face the camera and are lit like round threads. */
export function threadMaterial(look: FabricLook, type: FabricType, openness: Openness): MeshPhysicalNodeMaterial {
  const material = new MeshPhysicalNodeMaterial({ side: DoubleSide, transparent: true, premultipliedAlpha: true, forceSinglePass: true });
  material.name = 'loose-thread';
  material.userData.cloth = true;
  const a = attribute('endA', 'vec4');
  const b = attribute('endB', 'vec4');
  // Yarn that comes out of a weave stays wavy. Both ends of a piece move by their place, so that the pieces stay joined.
  const wavy = (point: Node<'vec3'>) => {
    const phase = point.y.mul(64).add(point.x.add(point.z).mul(40));
    return point.add(vec3(sin(phase), sin(phase.mul(0.7)).mul(0.4), cos(phase)).mul(WAVE));
  };
  const [from, to] = [wavy(a.xyz).toVar(), wavy(b.xyz).toVar()];
  const along = to.sub(from);
  const span = max(length(along), 1e-6);
  const axis = along.div(span);
  const middle = mix(from, to, 0.5);
  const toEye = cameraPosition.sub(middle);
  const side = normalize(cross(axis, toEye).add(1e-7));
  /** Size of one pixel at the thread. */
  const pixel = length(toEye).mul(2).div(cameraProjectionMatrix.mul(vec4(0, 1, 0, 0)).y.mul(screenSize.y));
  const radius = a.w.mul(0.9);
  const drawn = max(radius, pixel.mul(0.9));
  // The pieces overlap a little, so that no gap opens at a bend.
  const reach = positionGeometry.y.sub(0.5).mul(span.add(drawn.mul(0.8)));
  material.positionNode = middle.add(axis.mul(reach)).add(side.mul(positionGeometry.x.mul(drawn)));
  const x = varying(positionGeometry.x);
  const share = varying(radius.div(drawn).mul(b.w));
  const [worldAxis, worldSide] = [normalize(varying(axis)), normalize(varying(side))];
  const front = cross(worldAxis, worldSide);
  const toward = front.mul(dot(front, cameraPosition.sub(positionWorld)).sign());
  const textile = TEXTILES[type];
  const normal = normalize(worldSide.mul(x).add(toward.mul(sqrt(max(x.mul(x).oneMinus(), 0)))));
  const cover = smoothstep(1, min(fwidth(x), 1).oneMinus(), x.abs()).mul(share).toVar();
  material.colorNode = vec4(look.color, 1);
  material.roughnessNode = mix(textile.roughness[0], textile.roughness[1], look.sheen);
  material.normalNode = toView(normal);
  material.aoNode = openness.diffuse(positionWorld, toward);
  material.outputNode = vec4(output.rgb.mul(cover), cover);
  return material;
}
