// Models made of overlapping parts, such as the balloon dog, have surfaces inside them. The distance field and the
// fabric must not take these for the surface of the object.

import { Box3, BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { inspect, type TriangleMesh } from './mesh';

/** The mesh without the triangles that lie inside another closed part of it. */
export function outerSurface(mesh: TriangleMesh): TriangleMesh {
  const parts = connectedParts(mesh);
  if (parts.length < 2) return mesh;
  const solids = parts.map((indices) => {
    if (!inspect({ positions: mesh.positions, indices }).closed) return null;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    geometry.setIndex(new BufferAttribute(indices.slice(), 1));
    const box = new Box3();
    const point = new Vector3();
    for (const vertex of indices) box.expandByPoint(point.fromArray(mesh.positions, vertex * 3));
    return { tree: new MeshBVH(geometry), box };
  });

  // A direction along no axis or diagonal, so that the ray does not run along edges of regular models.
  const ray = new Ray(new Vector3(), new Vector3(0.5363, 0.6125, 0.5807).normalize());
  const corner = new Vector3();
  const kept: number[] = [];
  parts.forEach((indices, part) => {
    for (let t = 0; t < indices.length; t += 3) {
      ray.origin.set(0, 0, 0);
      for (let k = 0; k < 3; k++) ray.origin.add(corner.fromArray(mesh.positions, indices[t + k]! * 3));
      ray.origin.divideScalar(3);
      // A point is inside a closed surface when a ray from it crosses the surface an odd number of times.
      const hidden = solids.some((solid, other) =>
        other !== part && solid !== null && solid.box.containsPoint(ray.origin) && solid.tree.raycast(ray, DoubleSide).length % 2 === 1);
      if (!hidden) kept.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
    }
  });
  return { positions: mesh.positions, indices: Uint32Array.from(kept) };
}

/** The indices of each set of triangles that hang together by shared corners. */
function connectedParts({ positions, indices }: TriangleMesh): Uint32Array[] {
  const parent = Int32Array.from({ length: positions.length / 3 }, (_, i) => i);
  const root = (vertex: number) => {
    let at = vertex;
    while (parent[at] !== at) at = parent[at] = parent[parent[at]!]!;
    return at;
  };
  for (let t = 0; t < indices.length; t += 3) {
    parent[root(indices[t + 1]!)] = root(indices[t]!);
    parent[root(indices[t + 2]!)] = root(indices[t]!);
  }
  const parts = new Map<number, number[]>();
  for (let t = 0; t < indices.length; t += 3) {
    const key = root(indices[t]!);
    let part = parts.get(key);
    if (!part) parts.set(key, (part = []));
    part.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
  }
  return [...parts.values()].map((part) => Uint32Array.from(part));
}
