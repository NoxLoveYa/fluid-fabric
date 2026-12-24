// How much of the surroundings the object hides, baked once per object: a volume for everything near it, and a map for
// the floor. The environment light has no shadow of its own, so without this the object would look unlit by its own shape.

import { ClampToEdgeWrapping, Data3DTexture, DataTexture, DataUtils, HalfFloatType, LinearFilter, RedFormat, RGBAFormat, type PixelFormat } from 'three/webgpu';
import type { ObjectMeshData } from '../../contracts/geometry';

/** The volume covers the cube from -VOLUME_EXTENT to +VOLUME_EXTENT, the floor map the square of FLOOR_EXTENT. */
export const VOLUME_EXTENT = 1.15;
export const FLOOR_EXTENT = 1.9;
const VOLUME_SIZE = 24;
const FLOOR_SIZE = 76;
/** The volume of distances is finer, because the fabric rests only about a centimetre above the object. */
const DISTANCE_SIZE = 64;
/** Distances are known up to here. */
export const FARTHEST = 0.12;
/** Triangles are merged into patches of about this size, and those into clusters that stand in for them from afar. */
const PATCH_SIZE = 0.05;
const CLUSTER_SIZE = 0.3;
/** The bake leaves no edge longer than this: about one patch. Of the built-in objects, only the
 * scales of the dragon and the koi have longer ones. */
const LONGEST_EDGE = PATCH_SIZE;
/** No more cuts than this, so that a huge or strange model cannot hold up its loading. */
export const MOST_CUTS = 100_000;
/** A point closer than this to the middle of a cluster looks at its patches. */
const NEAR = 0.35;

/** Seven numbers per patch or cluster: centre, unit normal, area. */
const STRIDE = 7;

export interface Patches {
  readonly clusters: Float32Array;
  /** The patches of cluster i are those from starts[i] up to starts[i + 1]. */
  readonly starts: Uint32Array;
  readonly patches: Float32Array;
}

/** Things in the same cell that face the same way belong together, so that thin walls keep both of their sides. */
function cellOf(size: number, x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
  const [sx, sy, sz] = [Math.abs(nx), Math.abs(ny), Math.abs(nz)];
  const side = sx >= sy && sx >= sz ? (nx > 0 ? 0 : 1) : sy >= sz ? (ny > 0 ? 2 : 3) : nz > 0 ? 4 : 5;
  const cell = (value: number) => Math.floor(value / size) + 512;
  return ((cell(x) * 1024 + cell(y)) * 1024 + cell(z)) * 6 + side;
}

/** Sums of centre times area, of normal times area, and of area. */
type Sum = [number, number, number, number, number, number, number];

function add(sums: Map<number, Sum>, key: number, x: number, y: number, z: number, nx: number, ny: number, nz: number, area: number): void {
  let sum = sums.get(key);
  if (!sum) sums.set(key, (sum = [0, 0, 0, 0, 0, 0, 0]));
  sum[0] += x * area;
  sum[1] += y * area;
  sum[2] += z * area;
  sum[3] += nx * area;
  sum[4] += ny * area;
  sum[5] += nz * area;
  sum[6] += area;
}

/** The area is the one that the patch shows from the front, which is smaller than the sum when it is bent. */
function finish([x, y, z, nx, ny, nz, area]: Sum): Sum {
  const shown = Math.hypot(nx, ny, nz) || 1e-9;
  return [x / area, y / area, z / area, nx / shown, ny / shown, nz / shown, shown];
}

/**
 * A copy for the bake without large triangles, since the bake measures from vertices and merges whole triangles. The
 * longest edge is halved until it is short, level by level, so that the cap leaves the whole surface equally coarse.
 */
export function refine(object: ObjectMeshData): ObjectMeshData {
  const points = Array.from(object.positions);
  const directions = Array.from(object.normals);
  /** Triangles still to look at. The halves of a cut one join at the end. */
  const queue = Array.from(object.indices);
  const done: number[] = [];
  const middles = new Map<number, number>();
  const square = (a: number, b: number) =>
    (points[a * 3]! - points[b * 3]!) ** 2 + (points[a * 3 + 1]! - points[b * 3 + 1]!) ** 2 + (points[a * 3 + 2]! - points[b * 3 + 2]!) ** 2;
  let cuts = 0;
  for (let at = 0; at < queue.length; at += 3) {
    let [a, b, c] = [queue[at]!, queue[at + 1]!, queue[at + 2]!];
    const [ab, bc, ca] = [square(a, b), square(b, c), square(c, a)];
    const longest = Math.max(ab, bc, ca);
    if (longest <= LONGEST_EDGE ** 2 || cuts === MOST_CUTS) {
      done.push(a, b, c);
      continue;
    }
    // Turned until the longest edge runs from a to b.
    if (ab !== longest) [a, b, c] = bc === longest ? [b, c, a] : [c, a, b];
    const key = Math.min(a, b) * 2 ** 24 + Math.max(a, b);
    let middle = middles.get(key);
    if (middle === undefined) {
      middles.set(key, (middle = points.length / 3));
      for (let k = 0; k < 3; k++) points.push((points[a * 3 + k]! + points[b * 3 + k]!) / 2);
      const sum = [0, 1, 2].map((k) => directions[a * 3 + k]! + directions[b * 3 + k]!);
      const length = Math.hypot(...sum);
      // Opposite normals have no direction between them.
      for (let k = 0; k < 3; k++) directions.push(length > 1e-6 ? sum[k]! / length : directions[a * 3 + k]!);
    }
    queue.push(a, middle, c, middle, b, c);
    cuts++;
  }
  if (cuts === 0) return object;
  return { ...object, positions: new Float32Array(points), normals: new Float32Array(directions), indices: new Uint32Array(done) };
}

export function mergeTriangles({ positions, indices }: ObjectMeshData): Patches {
  const cells = new Map<number, Sum>();
  const corner = (index: number, k: number) => positions[indices[index]! * 3 + k]!;
  for (let i = 0; i < indices.length; i += 3) {
    const [ax, ay, az] = [corner(i, 0), corner(i, 1), corner(i, 2)];
    const [ux, uy, uz] = [corner(i + 1, 0) - ax, corner(i + 1, 1) - ay, corner(i + 1, 2) - az];
    const [vx, vy, vz] = [corner(i + 2, 0) - ax, corner(i + 2, 1) - ay, corner(i + 2, 2) - az];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const twice = Math.hypot(nx, ny, nz);
    if (twice === 0) continue;
    const [x, y, z] = [ax + (ux + vx) / 3, ay + (uy + vy) / 3, az + (uz + vz) / 3];
    add(cells, cellOf(PATCH_SIZE, x, y, z, nx, ny, nz), x, y, z, nx / twice, ny / twice, nz / twice, twice / 2);
  }

  const sums = new Map<number, Sum>();
  const members = new Map<number, Sum[]>();
  for (const sum of cells.values()) {
    const patch = finish(sum);
    const [x, y, z, nx, ny, nz] = patch;
    const key = cellOf(CLUSTER_SIZE, x, y, z, nx, ny, nz);
    add(sums, key, ...patch);
    if (!members.get(key)?.push(patch)) members.set(key, [patch]);
  }
  const starts = [0];
  for (const { length } of members.values()) starts.push(starts.at(-1)! + length);
  return {
    clusters: new Float32Array([...sums.values()].flatMap(finish)), starts: new Uint32Array(starts),
    patches: new Float32Array([...members.values()].flat(2)),
  };
}

/**
 * Hidden light at one point, as the first two bands of spherical harmonics: the hidden share of the whole sphere, and
 * the mean direction of what hides it. Only patches that face the point count, so a point inside the object sees none.
 */
export function hiddenAt({ clusters, starts, patches }: Patches, x: number, y: number, z: number, out: Float32Array): void {
  let [share, sx, sy, sz] = [0, 0, 0, 0];
  const look = (from: Float32Array, i: number) => {
    const dx = from[i]! - x;
    const dy = from[i + 1]! - y;
    const dz = from[i + 2]! - z;
    const facing = -(dx * from[i + 3]! + dy * from[i + 4]! + dz * from[i + 5]!);
    if (facing <= 0) return;
    const square = dx * dx + dy * dy + dz * dz;
    const distance = Math.sqrt(square);
    // The solid angle of a disc, which stays finite for a point that touches the patch.
    const solid = (1 - 1 / Math.sqrt(1 + from[i + 6]! / (Math.PI * square))) * (facing / distance) * 0.5;
    share += solid;
    sx += (solid * dx) / distance;
    sy += (solid * dy) / distance;
    sz += (solid * dz) / distance;
  };
  for (let c = 0; c < starts.length - 1; c++) {
    const i = c * STRIDE;
    const square = (clusters[i]! - x) ** 2 + (clusters[i + 1]! - y) ** 2 + (clusters[i + 2]! - z) ** 2;
    if (square > NEAR ** 2) look(clusters, i);
    else for (let p = starts[c]!; p < starts[c + 1]!; p++) look(patches, p * STRIDE);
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

/**
 * Distance to the surface of the object in the cube of VOLUME_EXTENT, below zero inside, for `size` voxels to each side.
 * Every vertex tells the voxels around it, which is exact enough where the surface is made of small triangles.
 */
export function distancesTo({ positions, normals }: ObjectMeshData, size: number): Float32Array {
  const result = new Float32Array(size ** 3).fill(FARTHEST);
  const nearest = new Float32Array(size ** 3).fill(FARTHEST ** 2);
  const voxel = (2 * VOLUME_EXTENT) / size;
  const first = (value: number) => Math.max(0, Math.ceil((value - FARTHEST + VOLUME_EXTENT) / voxel - 0.5));
  const last = (value: number) => Math.min(size - 1, Math.floor((value + FARTHEST + VOLUME_EXTENT) / voxel - 0.5));
  const centre = (index: number) => (index + 0.5) * voxel - VOLUME_EXTENT;
  for (let i = 0; i < positions.length; i += 3) {
    const [px, py, pz] = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
    for (let z = first(pz); z <= last(pz); z++) {
      const dz = centre(z) - pz;
      for (let y = first(py); y <= last(py); y++) {
        const dy = centre(y) - py;
        for (let x = first(px); x <= last(px); x++) {
          const dx = centre(x) - px;
          const square = dx * dx + dy * dy + dz * dz;
          const at = (z * size + y) * size + x;
          if (square >= nearest[at]!) continue;
          nearest[at] = square;
          result[at] = dx * normals[i]! + dy * normals[i + 1]! + dz * normals[i + 2]!;
        }
      }
    }
  }
  return result;
}

export interface Occlusion {
  /** R16F volume of `distancesTo`. */
  readonly distance: Data3DTexture;
  /** RGBA16F volume with the four numbers of `hiddenAt`. */
  readonly volume: Data3DTexture;
  /** R16F, x to the right and z down. The loss of an upward surface on the floor. */
  readonly floor: DataTexture;
  readonly floorY: number;
  /** Lowest and highest point of the object. */
  readonly bounds: { readonly bottom: number; readonly top: number };
  dispose(): void;
}

/** The floor lies this far below the object, which leaves room for the fabric. */
const FLOOR_GAP = 0.012;
/** Closer to a patch than about half its size, it no longer acts like a disc. The floor is measured this far down. */
const FLOOR_DROP = PATCH_SIZE / 2;

export function bakeOcclusion(object: ObjectMeshData): Occlusion {
  const { positions } = object;
  let [bottom, top] = [Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    bottom = Math.min(bottom, positions[i + 1]!);
    top = Math.max(top, positions[i + 1]!);
  }
  const floorY = bottom - FLOOR_GAP;
  const fine = refine(object);
  const patches = mergeTriangles(fine);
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
  const volumeOf = (values: Uint16Array<ArrayBuffer>, size: number, format: PixelFormat) => {
    const made = new Data3DTexture(values, size, size, size);
    Object.assign(made, { format, type: HalfFloatType, wrapR: ClampToEdgeWrapping, minFilter: LinearFilter, magFilter: LinearFilter, needsUpdate: true });
    return made;
  };
  const volume = volumeOf(voxels, n, RGBAFormat);
  const distance = volumeOf(Uint16Array.from(distancesTo(fine, DISTANCE_SIZE), DataUtils.toHalfFloat), DISTANCE_SIZE, RedFormat);

  const texels = new Uint16Array(FLOOR_SIZE ** 2);
  for (let j = 0, at = 0; j < FLOOR_SIZE; j++) {
    for (let i = 0; i < FLOOR_SIZE; i++) {
      hiddenAt(patches, centre(i, FLOOR_SIZE, FLOOR_EXTENT), floorY - FLOOR_DROP, centre(j, FLOOR_SIZE, FLOOR_EXTENT), hidden);
      texels[at++] = DataUtils.toHalfFloat(lossFor(hidden, 0, 1, 0));
    }
  }
  const floor = new DataTexture(texels, FLOOR_SIZE, FLOOR_SIZE, RedFormat, HalfFloatType);
  floor.minFilter = floor.magFilter = LinearFilter;
  floor.needsUpdate = true;

  return {
    volume, distance, floor, floorY, bounds: { bottom, top },
    dispose() {
      distance.dispose();
      volume.dispose();
      floor.dispose();
    },
  };
}
