// Models made of overlapping parts, such as the balloon dog, have surfaces inside them. The distance field and the
// fabric must not take these for the surface of the object.

import { Box3, BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { rim, type TriangleMesh, weld } from './mesh';

/** An upload can have thousands of parts. Only this many of the largest closed ones are looked into. */
const MOST_SOLIDS = 256;

/** The mesh without the triangles that lie inside another closed part of it. */
export function outerSurface(mesh: TriangleMesh): TriangleMesh {
  const welded = weld(mesh.positions);
  const isClosed = (indices: Uint32Array) =>
    indices.length >= 12 && rim(indices.map((vertex) => welded[vertex]!)).length === 0;
  // A part that is closed by itself stays on its own, even where it touches another. The rest, such as the faces of a
  // part with hard edges, hang together by place.
  const whole: Uint32Array[] = [];
  const pieces: number[] = [];
  for (const indices of connectedParts(mesh.indices, mesh.indices)) {
    if (isClosed(indices)) whole.push(indices);
    else for (const vertex of indices) pieces.push(vertex);
  }
  const rest = Uint32Array.from(pieces);
  const joined = connectedParts(rest, rest.map((vertex) => welded[vertex]!));
  const parts = [...whole, ...joined];
  if (parts.length < 2) return mesh;
  const closed = parts.flatMap((indices, part) => {
    if (part >= whole.length && !isClosed(indices)) return [];
    const box = new Box3();
    const point = new Vector3();
    for (const vertex of indices) box.expandByPoint(point.fromArray(mesh.positions, vertex * 3));
    box.getSize(point);
    return [{ part, indices, box, volume: point.x * point.y * point.z }];
  });
  const solids = closed.sort((a, b) => b.volume - a.volume).slice(0, MOST_SOLIDS).map(({ part, indices, box }) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    geometry.setIndex(new BufferAttribute(indices.slice(), 1));
    return { part, box, tree: new MeshBVH(geometry) };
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
      const hidden = solids.some((solid) =>
        solid.part !== part && solid.box.containsPoint(ray.origin) && solid.tree.raycast(ray, DoubleSide).length % 2 === 1);
      if (!hidden) kept.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
    }
  });
  return { positions: mesh.positions, indices: Uint32Array.from(kept) };
}

/** The indices of each set of triangles that hang together by corners with the same id in places. */
function connectedParts(indices: Uint32Array, places: Uint32Array): Uint32Array[] {
  const ids = places.reduce((most, id) => Math.max(most, id), -1) + 1;
  const parent = Int32Array.from({ length: ids }, (_, i) => i);
  const root = (place: number) => {
    let at = place;
    while (parent[at] !== at) at = parent[at] = parent[parent[at]!]!;
    return at;
  };
  for (let t = 0; t < places.length; t += 3) {
    parent[root(places[t + 1]!)] = root(places[t]!);
    parent[root(places[t + 2]!)] = root(places[t]!);
  }
  const parts = new Map<number, number[]>();
  for (let t = 0; t < indices.length; t += 3) {
    const key = root(places[t]!);
    let part = parts.get(key);
    if (!part) parts.set(key, (part = []));
    part.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
  }
  return [...parts.values()].map((part) => Uint32Array.from(part));
}
