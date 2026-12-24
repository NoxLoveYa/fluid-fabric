// Shapes around the y axis: the sphere, the vase and the statue form.

import type { ObjectMeshData } from '../../contracts/geometry';
import { fit, loft, vertexNormals, type TriangleMesh } from '../mesh/mesh';
import type { Vec3 } from '../mesh/vec3';

export interface ProfilePoint {
  readonly r: number;
  readonly y: number;
}

/**
 * Turns a profile around the y axis. The profile runs from a point on the axis to another one, and its solid side
 * is on the left in the (r, y) plane, as when going up the outside. `shape` changes the radius and moves the axis,
 * for forms that are not round.
 */
export function revolve(
  profile: readonly ProfilePoint[], sides: number,
  shape: (angle: number, y: number) => { radius: number; x?: number; z?: number } = () => ({ radius: 1 }),
): TriangleMesh {
  const place = ({ r, y }: ProfilePoint, angle: number): Vec3 => {
    const { radius, x = 0, z = 0 } = shape(angle, y);
    return [x + r * radius * Math.sin(angle), y, z + r * radius * Math.cos(angle)];
  };
  const rings = profile.slice(1, -1).map((point) => Array.from({ length: sides }, (_, i) => place(point, (i / sides) * 2 * Math.PI)));
  return loft(rings, place(profile[0]!, 0), place(profile[profile.length - 1]!, 0));
}

/** A finished built-in object: a sleeve along `axis`, centred, with its farthest point at `size`. Smooth, unless it has its own normals. */
export function sleeveObject(mesh: TriangleMesh, axis: 'x' | 'y' | 'z', size: number, normals = vertexNormals(mesh)): ObjectMeshData {
  fit(mesh.positions, size);
  return {
    positions: mesh.positions, indices: mesh.indices, normals,
    topology: { kind: 'sleeve', axis },
  };
}
