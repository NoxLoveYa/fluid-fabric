// How much of the surroundings the object hides, baked once per object: a volume for everything near it, and a map for
// the floor. The environment light has no shadow of its own, so without this the object would look unlit by its own shape.

import { ClampToEdgeWrapping, Data3DTexture, DataTexture, DataUtils, HalfFloatType, LinearFilter, RedFormat, RGBAFormat } from 'three/webgpu';
import type { ObjectMeshData } from '../../contracts/geometry';

/** The volume covers the cube from -VOLUME_EXTENT to +VOLUME_EXTENT, the floor map the square of FLOOR_EXTENT. */
export const VOLUME_EXTENT = 1.15;
export const FLOOR_EXTENT = 2.4;
const VOLUME_SIZE = 26;
const FLOOR_SIZE = 96;
/** Triangles are merged into patches of about this size. The baking time grows with the number of patches. */
const PATCH_SIZE = 0.12;

/** Seven numbers per patch: centre, unit normal, area. */
export type Patches = Float32Array;
const STRIDE = 7;

/** Merges triangles that lie in the same cell and face the same way, so that thin walls keep both of their sides. */
export function mergeTriangles({ positions, indices }: ObjectMeshData, size = PATCH_SIZE): Patches {
  const cells = new Map<number, number[]>();
  const corner = (index: number, k: number) => positions[indices[index]! * 3 + k]!;
  for (let i = 0; i < indices.length; i += 3) {
    const [ax, ay, az] = [corner(i, 0), corner(i, 1), corner(i, 2)];
    const [ux, uy, uz] = [corner(i + 1, 0) - ax, corner(i + 1, 1) - ay, corner(i + 1, 2) - az];
    const [vx, vy, vz] = [corner(i + 2, 0) - ax, corner(i + 2, 1) - ay, corner(i + 2, 2) - az];
    const [nx, ny, nz] = [(uy * vz - uz * vy) / 2, (uz * vx - ux * vz) / 2, (ux * vy - uy * vx) / 2];
    const area = Math.hypot(nx, ny, nz);
    if (area === 0) continue;
    const [cx, cy, cz] = [ax + (ux + vx) / 3, ay + (uy + vy) / 3, az + (uz + vz) / 3];
    const [sx, sy, sz] = [Math.abs(nx), Math.abs(ny), Math.abs(nz)];
    const side = sx >= sy && sx >= sz ? (nx > 0 ? 0 : 1) : sy >= sz ? (ny > 0 ? 2 : 3) : nz > 0 ? 4 : 5;
    const cell = (value: number) => Math.floor(value / size) + 512;
    const key = ((cell(cx) * 1024 + cell(cy)) * 1024 + cell(cz)) * 6 + side;
    let sum = cells.get(key);
    if (!sum) cells.set(key, (sum = [0, 0, 0, 0, 0, 0, 0]));
    sum[0]! += cx * area;
    sum[1]! += cy * area;
    sum[2]! += cz * area;
    sum[3]! += nx;
    sum[4]! += ny;
    sum[5]! += nz;
    sum[6]! += area;
  }
  const patches = new Float32Array(cells.size * STRIDE);
  let at = 0;
  for (const [x, y, z, nx, ny, nz, area] of cells.values() as Iterable<number[]> as Iterable<[number, number, number, number, number, number, number]>) {
    const length = Math.hypot(nx, ny, nz) || 1;
    patches.set([x / area, y / area, z / area, nx / length, ny / length, nz / length, length], at);
    at += STRIDE;
  }
  return patches;
}

/**
 * Hidden light at one point, as the first two bands of spherical harmonics: the hidden share of the whole sphere, and
 * the mean direction of what hides it. Only patches that face the point count, so a point inside the object sees none.
 */
export function hiddenAt(patches: Patches, x: number, y: number, z: number, out: Float32Array): void {
  let [share, sx, sy, sz] = [0, 0, 0, 0];
  for (let i = 0; i < patches.length; i += STRIDE) {
    const dx = patches[i]! - x;
    const dy = patches[i + 1]! - y;
    const dz = patches[i + 2]! - z;
    const facing = -(dx * patches[i + 3]! + dy * patches[i + 4]! + dz * patches[i + 5]!);
    if (facing <= 0) continue;
    const square = dx * dx + dy * dy + dz * dz;
    const distance = Math.sqrt(square);
    // The solid angle of a disc, which stays finite for a point that touches the patch.
    const solid = (1 - 1 / Math.sqrt(1 + patches[i + 6]! / (Math.PI * square))) * (facing / distance) * 0.5;
    share += solid;
    sx += (solid * dx) / distance;
    sy += (solid * dy) / distance;
    sz += (solid * dz) / distance;
  }
  // Patches behind each other are counted twice, so large sums bend toward 1.
  const bend = 1 / Math.cbrt(1 + share ** 3);
  out[0] = share * bend;
  out[1] = sx * bend;
  out[2] = sy * bend;
  out[3] = sz * bend;
}

/** Share of the light that a surface with this normal loses. `hidden` comes from `hiddenAt`. */
export function lossFor(hidden: Float32Array, nx: number, ny: number, nz: number): number {
  return Math.min(1, Math.max(0, hidden[0]! + 2 * (hidden[1]! * nx + hidden[2]! * ny + hidden[3]! * nz)));
}

export interface Occlusion {
  /** RGBA16F volume with the four numbers of `hiddenAt`. */
  readonly volume: Data3DTexture;
  /** R16F, x to the right and z down. The loss of an upward surface on the floor. */
  readonly floor: DataTexture;
  readonly floorY: number;
  /** Lowest and highest point, and the largest distance from the vertical axis. */
  readonly bounds: { readonly bottom: number; readonly top: number; readonly radius: number };
  dispose(): void;
}

/** The floor lies this far below the object, which leaves room for the fabric. */
const FLOOR_GAP = 0.012;

export function bakeOcclusion(object: ObjectMeshData): Occlusion {
  const { positions } = object;
  let [bottom, top, radius] = [Infinity, -Infinity, 0];
  for (let i = 0; i < positions.length; i += 3) {
    bottom = Math.min(bottom, positions[i + 1]!);
    top = Math.max(top, positions[i + 1]!);
    radius = Math.max(radius, Math.hypot(positions[i]!, positions[i + 2]!));
  }
  const floorY = bottom - FLOOR_GAP;
  const patches = mergeTriangles(object);
  const hidden = new Float32Array(4);
  const centre = (index: number, size: number, extent: number) => ((index + 0.5) / size) * 2 * extent - extent;

  const n = VOLUME_SIZE;
  const voxels = new Uint16Array(n ** 3 * 4);
  for (let z = 0, at = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        hiddenAt(patches, centre(x, n, VOLUME_EXTENT), centre(y, n, VOLUME_EXTENT), centre(z, n, VOLUME_EXTENT), hidden);
        for (let k = 0; k < 4; k++) voxels[at++] = DataUtils.toHalfFloat(hidden[k]!);
      }
    }
  }
  const volume = new Data3DTexture(voxels, n, n, n);
  volume.format = RGBAFormat;
  volume.type = HalfFloatType;
  volume.wrapR = ClampToEdgeWrapping;
  volume.minFilter = volume.magFilter = LinearFilter;
  volume.needsUpdate = true;

  const texels = new Uint16Array(FLOOR_SIZE ** 2);
  for (let j = 0, at = 0; j < FLOOR_SIZE; j++) {
    for (let i = 0; i < FLOOR_SIZE; i++) {
      hiddenAt(patches, centre(i, FLOOR_SIZE, FLOOR_EXTENT), floorY, centre(j, FLOOR_SIZE, FLOOR_EXTENT), hidden);
      texels[at++] = DataUtils.toHalfFloat(lossFor(hidden, 0, 1, 0));
    }
  }
  const floor = new DataTexture(texels, FLOOR_SIZE, FLOOR_SIZE, RedFormat, HalfFloatType);
  floor.minFilter = floor.magFilter = LinearFilter;
  floor.needsUpdate = true;

  return {
    volume, floor, floorY, bounds: { bottom, top, radius },
    dispose() {
      volume.dispose();
      floor.dispose();
    },
  };
}
