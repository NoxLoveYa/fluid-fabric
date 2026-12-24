// Models made of overlapping parts, such as the balloon dog, have surfaces inside them. The distance field and the
// fabric must not take these for the surface of the object.

import { Box3, BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { rim, type TriangleMesh, weld } from './mesh';

/** An upload can have thousands of parts. Only this many of the largest closed ones are looked into. */
const MOST_SOLIDS = 256;
/** How far apart the places on a triangle are that must all be inside before it counts as hidden. */
const LOOK_SPACING = 0.04;
/** Bounds the time an upload can take. Past it a triangle stays, which changes nothing on the outside of the object. */
const MOST_LOOKS = 500_000;

/** The mesh without the triangles that lie wholly inside another closed part of it. */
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
  // A point is inside a closed surface when a ray from it crosses the surface an odd number of times.
  const insideAnother = (part: number) => solids.some((solid) =>
    solid.part !== part && solid.box.containsPoint(ray.origin) && solid.tree.raycast(ray, DoubleSide).length % 2 === 1);
  const [a, b, c, middle] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  let looks = MOST_LOOKS;
  // A large triangle, such as half a side of a box, can be hidden at its middle and in the open elsewhere.
  const isHidden = (part: number) => {
    ray.origin.copy(middle);
    if (!insideAnother(part)) return false;
    const steps = Math.ceil(Math.sqrt(Math.max(a.distanceToSquared(b), b.distanceToSquared(c), c.distanceToSquared(a))) / LOOK_SPACING);
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; i + j <= steps; j++) {
        if (looks-- <= 0) return false;
        // Just inside the triangle: its edges may lie on the surface of the other part.
        ray.origin.copy(a).multiplyScalar(1 - (i + j) / steps).addScaledVector(b, i / steps).addScaledVector(c, j / steps).lerp(middle, 0.01);
        if (!insideAnother(part)) return false;
      }
    }
    return true;
  };
  const kept: number[] = [];
  parts.forEach((indices, part) => {
    for (let t = 0; t < indices.length; t += 3) {
      a.fromArray(mesh.positions, indices[t]! * 3);
      b.fromArray(mesh.positions, indices[t + 1]! * 3);
      c.fromArray(mesh.positions, indices[t + 2]! * 3);
      middle.copy(a).add(b).add(c).divideScalar(3);
      if (!isHidden(part)) kept.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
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
