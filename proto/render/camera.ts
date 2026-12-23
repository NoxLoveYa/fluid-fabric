import { cross, dot, normalize, sub, type Vec3 } from '../geometry/knot';

export interface Camera {
  readonly eye: Vec3;
  readonly target: Vec3;
  /** Vertical field of view in degrees. */
  readonly fov: number;
}

/** Column-major view projection for WebGPU (depth 0 to 1), with the right and up axes. */
export function viewProjection(camera: Camera, aspect: number): { matrix: Float32Array; right: Vec3; up: Vec3 } {
  const back = normalize(sub(camera.eye, camera.target));
  const right = normalize(cross([0, 1, 0], back));
  const up = cross(back, right);
  const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
  const near = 0.05;
  const far = 20;
  const a = far / (near - far);
  const view = [right, up, back].map((axis) => [...axis, -dot(axis, camera.eye)]);
  const matrix = new Float32Array(16);
  for (let column = 0; column < 4; column++) {
    const z = view[2]![column]!;
    const w = column === 3 ? 1 : 0;
    matrix[column * 4] = (f / aspect) * view[0]![column]!;
    matrix[column * 4 + 1] = f * view[1]![column]!;
    matrix[column * 4 + 2] = a * z + a * near * w;
    matrix[column * 4 + 3] = -z;
  }
  return { matrix, right, up };
}
