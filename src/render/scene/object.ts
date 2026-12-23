// The sculptural object: paint or metal under a clear coat, with a decal in the paint and wet fluid on top.

import { BufferAttribute, BufferGeometry, Color, Data3DTexture, Mesh, MeshPhysicalNodeMaterial, Vector2, Vector3, type Material, type Node } from 'three/webgpu';
import {
  atan, dot, float, fract, length, max, mix, normalize, normalLocal, normalWorld, positionLocal, positionWorldDirection,
  smoothstep, texture3D, transformNormalToView, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import type { ObjectMeshData } from '../../contracts/geometry';
import type { Settings } from '../../contracts/settings';
import type { ObjectFilmOutputs } from '../../contracts/simulation';
import type { Decal } from './decal';
import { VOLUME_EXTENT, type Occlusion } from './occlusion';
import { closeSeams, hullMaterial } from '../toon/hull';
import { crisp, type ToonLook } from '../toon/look';
import { drawnObjectMaterial } from '../toon/object';

/** How far the edge of the film stands out, as a slope of the normal. */
const FILM_RELIEF = 0.075;
const COAT_ROUGHNESS = 0.045;

export interface ObjectLayer {
  readonly mesh: Mesh;
  /** The line around it, in the drawn style. */
  readonly outline: Mesh;
  /** `occlusion` belongs to the same object. */
  bind(object: ObjectMeshData, film: ObjectFilmOutputs, occlusion: Occlusion): void;
  set(settings: Readonly<Settings>): void;
  dispose(): void;
}

/** What the object leaves of the environment light, at any place near it, and how near that is. Fabric and fluid use it as well. */
export interface Openness {
  /** Share of the soft light that reaches a surface. */
  diffuse(position: Node<'vec3'>, normal: Node<'vec3'>): Node<'float'>;
  /** Share of the light that comes from one direction, which is what a glossy surface mirrors. */
  toward(position: Node<'vec3'>, normal: Node<'vec3'>, direction: Node<'vec3'>): Node<'float'>;
  /** Distance to the surface of the object, up to `FARTHEST`. */
  distance(position: Node<'vec3'>): Node<'float'>;
  bind(occlusion: Occlusion): void;
  dispose(): void;
}

export function createOpenness(): Openness {
  const empty = new Data3DTexture(new Uint8Array(4), 1, 1, 1);
  // Without this, three.js binds a flat texture in its place, which WebGPU refuses.
  empty.needsUpdate = true;
  const volume = texture3D(empty);
  const away = texture3D(empty);
  // Half a voxel outward, away from the inside of the object, where the volume knows nothing.
  const hidden = (position: Node<'vec3'>, normal: Node<'vec3'>) =>
    volume.sample(position.add(normal.mul(0.04)).div(2 * VOLUME_EXTENT).add(0.5));
  return {
    diffuse(position, normal) {
      const at = hidden(position, normal);
      return at.x.add(dot(at.yzw, normal).mul(2)).oneMinus().clamp(0.03, 1);
    },
    toward(position, normal, direction) {
      const at = hidden(position, normal);
      return smoothstep(0.85, 0.35, at.x.add(dot(at.yzw, direction).mul(3)));
    },
    distance: (position) => away.sample(position.div(2 * VOLUME_EXTENT).add(0.5)).level(float(0)).r,
    bind(baked) {
      volume.value = baked.volume;
      away.value = baked.distance;
    },
    dispose: () => empty.dispose(),
  };
}

export function createObjectLayer(decal: Decal, openness: Openness, toon: ToonLook): ObjectLayer {
  const color = uniform(new Color());
  const roughness = uniform(0);
  const metalness = uniform(0);
  const clearcoat = uniform(0);
  /** Angle as a share of a turn, height, and half size of the decal in the scene. */
  const place = uniform(new Vector3(0, 0, 1));
  const side = uniform(new Vector2(0, 1));
  const emptyFilm = new Data3DTexture(new Uint8Array(4), 1, 1, 1);
  const film = texture3D(emptyFilm);
  const filmExtent = uniform(1);
  let bounds: Occlusion['bounds'] = { bottom: -1, top: 1 };
  let last: Readonly<Settings> | null = null;
  let object = false;

  const material = new MeshPhysicalNodeMaterial();
  const normal = normalize(normalLocal).toVar();

  // Around the vertical axis: 0 is on the right, and a quarter turn is the front. Seen from outside, the angle grows
  // to the left. The arc at the place itself keeps the print in shape on parts that are close to the axis.
  const fromAxis = length(positionLocal.xz);
  const turns = atan(positionLocal.z, positionLocal.x).div(2 * Math.PI);
  const around = fract(turns.sub(place.x).add(0.5)).sub(0.5).mul(-2 * Math.PI).mul(fromAxis);
  const mark = decal.at(decal.place(vec2(around, positionLocal.y.sub(place.y)), place.z));
  // What faces the side of the decal is printed, and farther from the axis what faces outward.
  const outward = normalize(positionLocal.xz.add(vec2(1e-5, 0)));
  const facing = max(dot(normal.xz, side), dot(normal.xz, outward).mul(smoothstep(0.1, 0.4, fromAxis)));
  const printed = mark.a.mul(smoothstep(0.02, 0.16, facing));
  const filmAt = (offset: Node<'vec3'>) => film.sample(positionLocal.add(offset).div(filmExtent.mul(2)).add(0.5));
  const thick = (amount: Node<'float'>) => smoothstep(0.1, 0.42, amount);
  const wet = filmAt(vec3(0)).toVar();
  const cover = thick(wet.a).toVar();
  const step = 0.03;
  const rise = vec3(
    thick(filmAt(vec3(step, 0, 0)).a).sub(thick(filmAt(vec3(-step, 0, 0)).a)),
    thick(filmAt(vec3(0, step, 0)).a).sub(thick(filmAt(vec3(0, -step, 0)).a)),
    thick(filmAt(vec3(0, 0, step)).a).sub(thick(filmAt(vec3(0, 0, -step)).a)),
  ).div(2 * step);
  const slope = rise.sub(normal.mul(dot(rise, normal)));
  const filmNormal = transformNormalToView(normalize(normal.sub(slope.mul(cover.mul(FILM_RELIEF)))));

  const base = mix(color, mark.rgb, printed);
  const pigment = wet.rgb.div(max(wet.a, 0.004));
  // A thin edge lets the paint through, a full film shows its own colour.
  const colored = mix(base, pigment.mul(mix(base, vec3(1), 0.72)), cover.mul(0.96));
  const mirrored = positionWorldDirection.reflect(normalWorld);
  const open = openness.toward(positionLocal, normal, mirrored).toVar();
  // The colour of a metal is its reflection.
  const metal = metalness.mul(printed.mul(0.85).oneMinus()).mul(cover.oneMinus()).toVar();
  material.colorNode = vec4(colored.mul(mix(1, open.mul(0.8).add(0.2), metal)), 1);
  material.roughnessNode = mix(mix(roughness, max(roughness, 0.3), printed), 0.12, cover);
  material.metalnessNode = metal;
  material.specularIntensityNode = open;
  material.clearcoatNode = max(clearcoat, cover).mul(open);
  material.clearcoatRoughnessNode = float(COAT_ROUGHNESS);
  material.normalNode = filmNormal;
  material.clearcoatNormalNode = filmNormal;
  material.aoNode = openness.diffuse(positionLocal, normal);

  // The edge of the print is sharp already, and the film gets one.
  const covered = crisp(wet.a, 0.22).toVar();
  const drawn = drawnObjectMaterial(toon, {
    color: mix(base, pigment, covered), roughness, metalness: metalness.mul(covered.oneMinus()), clearcoat, wet: covered,
  }, openness);

  const mesh: Mesh = new Mesh(new BufferGeometry(), material);
  mesh.name = 'object';
  mesh.castShadow = mesh.receiveShadow = true;
  const outline = new Mesh(mesh.geometry, hullMaterial(toon));
  outline.name = 'object-outline';
  outline.visible = false;

  function set(settings: Readonly<Settings>): void {
    last = settings;
    const isDrawn = settings['style.mode'] === 'toon';
    mesh.material = isDrawn ? drawn : material;
    outline.visible = isDrawn && settings['style.outline'] > 0;
    if (outline.visible && object) toon.creases.value = closeSeams(mesh.geometry) ? 1 : 0;
    color.value.set(settings['object.color']);
    roughness.value = settings['object.roughness'];
    metalness.value = settings['object.metalness'];
    clearcoat.value = settings['object.clearcoat'];
    const height = bounds.top - bounds.bottom;
    place.value.set(
      settings['decal.object.u'], bounds.bottom + height * settings['decal.object.v'],
      (height * settings['decal.object.scale']) / 2,
    );
    const angle = 2 * Math.PI * settings['decal.object.u'];
    side.value.set(Math.cos(angle), Math.sin(angle));
    decal.set(
      settings['decal.object.pattern'], settings['decal.object.color'], settings['decal.object.rotation'],
      settings['decal.object.opacity'],
    );
  }

  return {
    mesh, outline, set,
    bind(shape, { map, halfExtent }, occlusion) {
      mesh.geometry.dispose();
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(shape.positions, 3));
      geometry.setAttribute('normal', new BufferAttribute(shape.normals, 3));
      geometry.setIndex(new BufferAttribute(shape.indices, 1));
      mesh.geometry = outline.geometry = geometry;
      object = true;
      film.value = map;
      filmExtent.value = halfExtent;
      bounds = occlusion.bounds;
      if (last) set(last);
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
      drawn.dispose();
      (outline.material as Material).dispose();
      emptyFilm.dispose();
    },
  };
}
