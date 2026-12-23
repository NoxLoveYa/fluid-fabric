// The sculptural object: paint or metal under a clear coat, with a decal in the paint and wet fluid on top.

import { BufferAttribute, BufferGeometry, Color, Data3DTexture, Mesh, MeshPhysicalNodeMaterial, Vector2, Vector3, Vector4, type Material, type Node } from 'three/webgpu';
import {
  abs, atan, cross, dFdx, dFdy, dot, float, fract, length, max, min, mix, normalize, normalLocal, normalWorld, positionLocal, positionWorldDirection, select,
  smoothstep, texture3D, transformNormalToView, uniform, uniformArray, vec2, vec3, vec4,
} from 'three/tsl';
import type { ObjectMeshData } from '../../contracts/geometry';
import { FLUID_IDS, type Settings } from '../../contracts/settings';
import type { ObjectFilmOutputs } from '../../contracts/simulation';
import { opacityOf, setOpacities } from '../fluid/look';
import type { Decal } from './decal';
import { VOLUME_EXTENT, type Occlusion } from './occlusion';
import { closeSeams, hullMaterial } from '../toon/hull';
import { crisp, type ToonLook } from '../toon/look';
import { drawnObjectMaterial } from '../toon/object';

/** The most that the edge of the film leans, as a slope of the normal. A steep edge would mirror the dark floor. */
const FILM_LEAN = 0.38;
/** The film is averaged over this distance, about one of its voxels, or their corners would show. */
const FILM_BLUR = 0.03;
/** Amount of film where it begins, and where it is whole. A clear fluid never leaves more than about 0.25. Any wider apart, a thin trace is a blurred smudge. */
const FILM = [0.045, 0.1] as const;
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
  const fluids = uniformArray<'vec4'>(FLUID_IDS.map(() => new Vector4()), 'vec4');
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
  // Only places along the surface hold film, so all samples lie in its plane.
  const flatU = normalize(cross(normal, select(abs(normal.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)))).toVar();
  const flatV = cross(normal, flatU).toVar();
  const filmAt = (offset: Node<'vec3'>) => film.sample(positionLocal.add(offset).div(filmExtent.mul(2)).add(0.5));
  const ring = Array.from({ length: 8 }, (_, k) => {
    const [x, y] = [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)];
    // Every other one lies closer, which makes the average round.
    const away = FILM_BLUR * (k % 2 ? 0.6 : 1.1);
    const way = flatU.mul(x).add(flatV.mul(y));
    return { way: way.div(away), value: filmAt(way.mul(away)).toVar() };
  });
  const wet = ring.reduce<Node<'vec4'>>((sum, { value }) => sum.add(value), filmAt(vec3(0)).mul(2)).div(10).toVar();
  const cover = smoothstep(...FILM, wet.a).toVar();
  /** 1 on the edge and 0 where the film is whole, so that only the edge is round. */
  const bank = cover.mul(cover.oneMinus()).mul(4).toVar();
  const rise = ring.reduce<Node<'vec3'>>((sum, { way, value }) => sum.add(way.mul(value.a)), vec3(0)).div(8 * (FILM[1] - FILM[0]) * 16).toVar();
  const lean = rise.mul(min(FILM_LEAN, length(rise)).div(max(length(rise), 1e-4))).mul(bank);
  const filmNormal = transformNormalToView(normalize(normal.sub(lean))).toVar();
  // The round edge shows in its reflections. In the light on the paint it would be a grey line on the shaded side.
  const paintNormal = transformNormalToView(normalize(normal.sub(lean.mul(0.25))));
  // Seen from far away the round edge is a pixel wide, and a sharp highlight on it would break into dots.
  const spread = dot(dFdx(filmNormal), dFdx(filmNormal)).add(dot(dFdy(filmNormal), dFdy(filmNormal))).mul(0.5).min(0.3).mul(bank).mul(cover);
  const base = mix(color, mark.rgb, printed);
  const pigment = wet.rgb.div(max(wet.a, 0.004)).toVar();
  // Thin film is a coloured glass over the paint. It dries from its edge, where most of the colour stays. Where it is thick, an
  // opaque fluid hides the paint.
  const opacity = opacityOf(fluids, pigment).toVar();
  const hue = pigment.div(max(max(pigment.x, pigment.y), max(pigment.z, 0.02))).max(0.03);
  // A pale fluid on pale paint must not get darker than both.
  // Clear water leaves a wet place: a little deeper in colour, with a dark line where it ends.
  const clear = smoothstep(0.25, 0.05, opacity).toVar();
  const glass = max(base.mul(hue.pow(vec3(cover.mul(0.5).add(bank.mul(0.32)).mul(max(opacity.mul(1.6).min(1), clear.mul(0.7)))))), min(base, pigment))
    .mul(cover.mul(0.14).add(bank.mul(0.36)).mul(clear).oneMinus());
  const hides = cover.mul(cover).mul(smoothstep(0.15, 0.7, opacity)).mul(0.96).toVar();
  const colored = mix(glass, pigment, hides);
  const mirrored = positionWorldDirection.reflect(normalWorld);
  const open = openness.toward(positionLocal, normal, mirrored).toVar();
  // The colour of a metal is its reflection.
  const metal = metalness.mul(printed.mul(0.85).oneMinus()).mul(hides.oneMinus()).toVar();
  material.colorNode = vec4(colored.mul(mix(1, open.mul(0.8).add(0.2), metal)), 1);
  material.roughnessNode = mix(mix(roughness, max(roughness, 0.3), printed), 0.12, cover);
  material.metalnessNode = metal;
  material.specularIntensityNode = open;
  material.clearcoatNode = max(clearcoat, cover).mul(open);
  material.clearcoatRoughnessNode = spread.add(COAT_ROUGHNESS ** 4).pow(0.25);
  material.normalNode = paintNormal;
  material.clearcoatNormalNode = filmNormal;
  material.aoNode = openness.diffuse(positionLocal, normal);

  // The edge of the print is sharp already, and the film gets one.
  const covered = crisp(wet.a, 0.07).toVar();
  const drawn = drawnObjectMaterial(toon, {
    color: mix(base, mix(glass, pigment, smoothstep(0.15, 0.7, opacity)), covered), roughness, metalness: metalness.mul(covered.oneMinus()), clearcoat, wet: covered,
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
    setOpacities(fluids, settings);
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
