// Meshes and materials of the placeholder stage. They read every output once, so that a missing one shows up.

import {
  BufferAttribute, BufferGeometry, Color, CylinderGeometry, DataTexture, DoubleSide, InstancedBufferGeometry, Mesh,
  MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, SphereGeometry, Vector2, type Node,
} from 'three/webgpu';
import {
  attribute, cross, dot, fwidth, int, max, min, mix, normalize, positionGeometry, positionLocal, select, smoothstep, sqrt,
  step, texture, texture3D, transformNormalToView, uniform, uniformArray, varying, vec3,
} from 'three/tsl';
import type { ObjectMeshData } from '../contracts/geometry';
import { FLUID_IDS } from '../contracts/settings';
import type { FabricOutputs, InstancedOutputs, ObjectFilmOutputs, ParticleOutputs, SegmentOutputs } from '../contracts/simulation';

export function createLook() {
  return {
    fabricColor: uniform(new Color()),
    objectColor: uniform(new Color()),
    objectRoughness: uniform(0),
    objectMetalness: uniform(0),
    objectClearcoat: uniform(0),
    threadThickness: uniform(0),
    weaveCells: uniform(new Vector2(1, 1)),
    fluidColors: uniformArray<'color'>(FLUID_IDS.map(() => new Color()), 'color'),
    // One texel stands in until the first setWeaveTile, so that the material can be built.
    weaveTile: texture(new DataTexture(new Uint8Array(4), 1, 1)),
  };
}
export type Look = ReturnType<typeof createLook>;

export function objectMesh(object: ObjectMeshData, film: ObjectFilmOutputs, look: Look): Mesh {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(object.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(object.normals, 3));
  geometry.setIndex(new BufferAttribute(object.indices, 1));
  const wet = texture3D(film.map, positionLocal.div(2 * film.halfExtent).add(0.5));
  const material = new MeshPhysicalNodeMaterial();
  material.colorNode = look.objectColor.mul(wet.a.oneMinus()).add(wet.rgb);
  material.roughnessNode = mix(look.objectRoughness, 0.15, wet.a);
  material.metalnessNode = look.objectMetalness;
  material.clearcoatNode = look.objectClearcoat;
  return new Mesh(geometry, material);
}

export function fabricMesh(fabric: FabricOutputs, look: Look): Mesh {
  const geometry = new BufferGeometry();
  geometry.setIndex(fabric.index);
  geometry.setAttribute('gridUv', fabric.gridUv);
  geometry.setAttribute('position', fabric.position);
  geometry.setAttribute('normal', fabric.normal);
  geometry.setAttribute('strain', fabric.strain);

  const uv = attribute('gridUv', 'vec2');
  const strain = attribute('strain', 'vec4');
  const cell = texture(fabric.cellMap, uv);
  const stain = texture(fabric.stainMap, uv);
  const film = texture(fabric.filmMap, uv);
  const moisture = texture(fabric.moistureMap, uv);

  // threadHalfWidth from the contract.
  const stretch = max(0.25, sqrt(max(0, strain.x.mul(strain.y))));
  const halfWidth = min(1, look.threadThickness.div(sqrt(stretch)));
  const toThread = look.weaveTile.sample(uv.mul(look.weaveCells)).r;
  const soft = max(fwidth(toThread), 0.001);
  const thread = smoothstep(halfWidth.sub(soft), halfWidth.add(soft), toThread).oneMinus();

  const covered = smoothstep(0, 0.006, film.a);
  const soaked = look.fabricColor.mul(stain.a.oneMinus()).add(stain.rgb).mul(moisture.r.mul(0.25).oneMinus());
  const material = new MeshStandardNodeMaterial({ side: DoubleSide, alphaToCoverage: true });
  material.colorNode = mix(soaked, film.rgb.div(max(film.a, 0.0001)), covered.mul(0.7));
  material.roughnessNode = mix(0.75, 0.2, covered.mul(moisture.g));
  material.opacityNode = thread.mul(step(0.5, cell.r));
  return new Mesh(geometry, material);
}

export type InstancedMesh = Mesh<InstancedBufferGeometry>;

function instancedMesh(shape: BufferGeometry, outputs: InstancedOutputs, buffers: Record<string, BufferAttribute>): InstancedMesh {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(shape.index);
  geometry.setAttribute('position', shape.getAttribute('position'));
  geometry.setAttribute('normal', shape.getAttribute('normal'));
  for (const [name, buffer] of Object.entries(buffers)) geometry.setAttribute(name, buffer);
  geometry.instanceCount = outputs.count;
  return new Mesh(geometry, new MeshStandardNodeMaterial({ roughness: 0.25 }));
}

/** Ellipsoids of the volume of the particle, long or flat along its axis. */
export function particleMesh(fluid: ParticleOutputs, look: Look): InstancedMesh {
  const mesh = instancedMesh(new SphereGeometry(1, 14, 10), fluid, {
    centre: fluid.position, axis: fluid.axis, velocity: fluid.velocity,
  });
  const centre = attribute('centre', 'vec4');
  const axis = attribute('axis', 'vec4');
  const along = axis.w.pow(2 / 3);
  const across = axis.w.pow(-1 / 3);
  const stretched = (point: Node<'vec3'>, long: Node<'float'>, wide: Node<'float'>) => {
    const part = axis.xyz.mul(dot(point, axis.xyz));
    return part.mul(long).add(point.sub(part).mul(wide));
  };
  const material = mesh.material as MeshStandardNodeMaterial;
  material.positionNode = centre.xyz.add(stretched(positionGeometry, along, across).mul(centre.w));
  material.normalNode = viewNormal(stretched(positionGeometry, along.reciprocal(), across.reciprocal()));
  material.colorNode = fluidColor(look, attribute('velocity', 'vec4').w);
  return mesh;
}

/** Cylinders between the two ends. */
export function segmentMesh(segments: SegmentOutputs, look: Look, kind: 'string' | 'thread'): InstancedMesh {
  const mesh = instancedMesh(new CylinderGeometry(1, 1, 1, 8, 1), segments, { endA: segments.a, endB: segments.b });
  const a = attribute('endA', 'vec4');
  const b = attribute('endB', 'vec4');
  const axis = normalize(b.xyz.sub(a.xyz).add(vec3(0, 1e-6, 0)));
  const side = normalize(cross(axis, select(axis.y.abs().lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0))));
  const front = cross(side, axis);
  const round = side.mul(positionGeometry.x).add(front.mul(positionGeometry.z));
  const material = mesh.material as MeshStandardNodeMaterial;
  material.positionNode = mix(a.xyz, b.xyz, positionGeometry.y.add(0.5)).add(round.mul(a.w));
  material.normalNode = viewNormal(round);
  if (kind === 'string') {
    material.colorNode = fluidColor(look, b.w);
  } else {
    material.colorNode = look.fabricColor;
    material.opacityNode = varying(b.w);
    material.alphaToCoverage = true;
  }
  return mesh;
}

function viewNormal(local: Node<'vec3'>) {
  return normalize(varying(transformNormalToView(local)));
}

function fluidColor(look: Look, fluidIndex: Node<'float'>) {
  return varying(look.fluidColors.element(int(fluidIndex.add(0.5))));
}
