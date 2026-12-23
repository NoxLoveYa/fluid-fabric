// Keeps the fabric of a sleeve out of the object, measured against its triangles.

import { Vector3 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import type { ObjectMeshData } from '../../contracts/geometry';
import { sampleField, voxelSize, type DistanceField } from '../distanceField';
import { inspect } from '../mesh/mesh';

/** How far the fabric sits from the object. */
export const FABRIC_OFFSET = 0.012;
/** The least distance between the object and the middle of a triangle or of one of its edges. */
const MIDDLE_CLEARANCE = 0.006;

/**
 * The field is only good to a fraction of a voxel, and a flat triangle cuts into a round surface even when its
 * corners are clear. So the vertices, edge middles and centres near the surface are measured against the triangles
 * of the object, and pushed out where they are too close.
 */
export function clearSurface(
  mesh: ObjectMeshData, field: DistanceField, tree: MeshBVH, triangles: Uint32Array, p: Float32Array, cu: number, cv: number,
): void {
  const index = tree.geometry.index!.array;
  const { closed } = inspect(mesh);
  const voxel = voxelSize(field.resolution);
  const point = new Vector3();
  const corners = [new Vector3(), new Vector3(), new Vector3()] as const;
  const normal = new Vector3();
  const away = new Vector3();
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };

  /** How much the point must move along `away` to be `clearance` outside the object. */
  const shortfall = (clearance: number): number => {
    const estimate = sampleField(field, point.x, point.y, point.z);
    if (estimate > clearance + voxel) return 0;
    tree.closestPointToPoint(point, hit);
    const face = hit.faceIndex * 3;
    corners.forEach((corner, k) => corner.fromArray(mesh.positions, index[face + k]! * 3));
    normal.subVectors(corners[1], corners[0]).cross(away.subVectors(corners[2], corners[0])).normalize();
    away.subVectors(point, hit.point);
    // Close to the surface the face tells the side; the parts of a model may overlap, so farther in the field does.
    const inside = closed && (estimate < -voxel || (estimate <= voxel && away.dot(normal) < 0));
    if (!inside && hit.distance >= clearance) return 0;
    if (hit.distance < 1e-6) away.copy(normal);
    else away.multiplyScalar((inside ? -1 : 1) / hit.distance);
    return clearance - (inside ? -hit.distance : hit.distance);
  };

  // Only what moved in the last pass, and the triangles around it, needs another look.
  let changed = new Uint8Array(cu * (cv + 1)).fill(1);
  let next = new Uint8Array(cu * (cv + 1));
  const move = (vertex: number, amount: number) => {
    // The hems are the two outer rows, which stay where they are.
    if (vertex < cu || vertex >= cu * cv) return;
    next[vertex] = 1;
    p[vertex * 3] = p[vertex * 3]! + away.x * amount;
    p[vertex * 3 + 1] = p[vertex * 3 + 1]! + away.y * amount;
    p[vertex * 3 + 2] = p[vertex * 3 + 2]! + away.z * amount;
  };

  // The corners that each sample lies between: three edge middles and the centre.
  const samples = [[0, 1], [1, 2], [2, 0], [0, 1, 2]] as const;
  for (let pass = 0; pass < 16; pass++) {
    let moved = 0;
    for (let t = 0; t < triangles.length; t += 3) {
      if (!changed[triangles[t]!] && !changed[triangles[t + 1]!] && !changed[triangles[t + 2]!]) continue;
      for (const sample of samples) {
        point.set(0, 0, 0);
        for (const corner of sample) point.add(corners[0].fromArray(p, triangles[t + corner]! * 3));
        point.divideScalar(sample.length);
        const amount = shortfall(MIDDLE_CLEARANCE);
        if (amount <= 0) continue;
        for (const corner of sample) move(triangles[t + corner]!, amount + 0.001);
        moved++;
      }
    }
    for (let v = cu; v < cu * cv; v++) {
      if (!changed[v] && !next[v]) continue;
      point.fromArray(p, v * 3);
      const amount = shortfall(FABRIC_OFFSET * 0.75);
      if (amount <= 0) continue;
      move(v, amount + FABRIC_OFFSET * 0.25);
      moved++;
    }
    if (moved === 0) break;
    [changed, next] = [next, changed.fill(0)];
  }
}
