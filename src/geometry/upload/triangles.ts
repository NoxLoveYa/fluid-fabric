// The triangles of a loaded scene, in world space.

import { InstancedMesh, Matrix4, Vector3, type Mesh, type Object3D } from 'three';
import { ObjectLoadError, UPLOAD_READ_TRIANGLES } from '../../contracts/geometry';

/** Three corners of three coordinates for each triangle. Refuses a scene with too many triangles before copying them. */
export function collectTriangles(root: Object3D): Float32Array {
  root.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  let triangles = 0;
  root.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh || !mesh.geometry.getAttribute('position')) return;
    meshes.push(mesh);
    const corners = mesh.geometry.getIndex()?.count ?? mesh.geometry.getAttribute('position').count;
    triangles += Math.floor(corners / 3) * (mesh instanceof InstancedMesh ? mesh.count : 1);
  });
  if (triangles > UPLOAD_READ_TRIANGLES) {
    throw new ObjectLoadError('too-many-triangles', `The model has ${triangles} triangles; the limit is ${UPLOAD_READ_TRIANGLES}`);
  }

  const result = new Float32Array(triangles * 9);
  const point = new Vector3();
  const world = new Matrix4();
  const instance = new Matrix4();
  let at = 0;
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex();
    const corners = Math.floor((index?.count ?? position.count) / 3) * 3;
    const copies = mesh instanceof InstancedMesh ? mesh.count : 1;
    for (let copy = 0; copy < copies; copy++) {
      world.copy(mesh.matrixWorld);
      if (mesh instanceof InstancedMesh) {
        mesh.getMatrixAt(copy, instance);
        world.multiply(instance);
      }
      // A mirrored placement turns the triangles around, so their corners are taken in the other order.
      const mirrored = world.determinant() < 0;
      for (let i = 0; i < corners; i++) {
        const corner = mirrored && i % 3 !== 0 ? i + (i % 3 === 1 ? 1 : -1) : i;
        const vertex = index ? index.getX(corner) : corner;
        // The getters also resolve quantised and interleaved attributes.
        if (vertex >= position.count) throw new ObjectLoadError('parse-failed', 'The model refers to a missing vertex');
        point.fromBufferAttribute(position, vertex).applyMatrix4(world);
        point.toArray(result, at);
        at += 3;
      }
    }
  }
  return result;
}
