// The stub fabric: every vertex is a damped spring toward its rest place plus the pull of the active tools.

import {
  BufferAttribute, ClampToEdgeWrapping, DataTexture, DynamicDrawUsage, LinearFilter, RepeatWrapping, RGBAFormat,
  UnsignedByteType, Vector3,
} from 'three/webgpu';
import type { ObjectMeshData } from '../contracts/geometry';
import type { Vec3 } from '../contracts/simulation';
import { buildGrid, distance, gridIndices, type Grid } from './grid';

const STIFFNESS = 500;
const DAMPING = 26;
/** Below this offset and speed the fabric counts as resting and snaps to its rest place. */
const REST_LIMIT = 1e-4;
/**
 * Displaced fabric stays this far above the object. Fabric that slid sideways stays higher, because the long flat
 * triangles between its vertices would cut through a round surface.
 */
const CLEARANCE = 0.004;

export interface FabricHit {
  readonly distance: number;
  readonly cell: number;
  readonly u: number;
  readonly v: number;
  readonly position: Vector3;
  readonly normal: Vector3;
}

/** A tool that displaces the fabric around one point of the grid. */
export interface Pull {
  readonly u: number;
  readonly v: number;
  readonly offset: Vector3;
  /** Share of the offset at a distance in world units along the fabric. */
  readonly weight: (distance: number) => number;
}

export interface SurfacePoint {
  readonly position: Vector3;
  readonly normal: Vector3;
  readonly tangentU: Vector3;
  readonly tangentV: Vector3;
}

export class StubFabric {
  readonly grid: Grid;
  readonly index: BufferAttribute;
  readonly gridUv: BufferAttribute;
  readonly position: BufferAttribute;
  readonly normal: BufferAttribute;
  readonly tangent: BufferAttribute;
  readonly strain: BufferAttribute;
  readonly cellMap: DataTexture;
  /** One byte per cell, 1 when alive. */
  cells: Uint8Array;
  /** Counts the changes of the shape, so that others know when to rebuild what depends on it. */
  shapeVersion = 0;

  private readonly offset: Float32Array;
  private readonly velocity: Float32Array;
  private readonly restNormal: Float32Array;
  private readonly restAngle: Float32Array;
  private resting = true;

  constructor(object: ObjectMeshData) {
    this.grid = buildGrid(object);
    const { cells: [cu, cv], closedV, vertexCount } = this.grid;
    const dynamic = () => new BufferAttribute(new Float32Array(vertexCount * 4), 4).setUsage(DynamicDrawUsage);
    this.position = dynamic();
    this.normal = dynamic();
    this.tangent = dynamic();
    this.strain = dynamic();
    this.index = new BufferAttribute(gridIndices(this.grid.cells), 1);
    const uv = new Float32Array(vertexCount * 2);
    for (let i = 0; i < vertexCount; i++) uv.set([(i % (cu + 1)) / cu, Math.floor(i / (cu + 1)) / cv], i * 2);
    this.gridUv = new BufferAttribute(uv, 2);
    this.offset = new Float32Array(vertexCount * 3);
    this.velocity = new Float32Array(vertexCount * 3);
    this.restAngle = new Float32Array(vertexCount);
    this.cells = new Uint8Array(cu * cv).fill(1);
    this.cellMap = new DataTexture(new Uint8Array(cu * cv * 4), cu, cv, RGBAFormat, UnsignedByteType);
    this.cellMap.magFilter = this.cellMap.minFilter = LinearFilter;
    this.cellMap.wrapS = RepeatWrapping;
    this.cellMap.wrapT = closedV ? RepeatWrapping : ClampToEdgeWrapping;
    this.updateShape();
    for (let i = 0; i < vertexCount; i++) this.restAngle[i] = this.strain.getZ(i);
    this.updateShape();
    this.restNormal = (this.normal.array as Float32Array).slice();
    this.updateCells();
  }

  /** Returns every torn cell to life, or restores a snapshot of `cells`. */
  restoreCells(snapshot: Uint8Array | null): void {
    if (snapshot) this.cells = snapshot.slice();
    else this.cells.fill(1);
    this.updateCells();
  }

  /** Puts the shape back to rest at once. */
  settle(): void {
    this.offset.fill(0);
    this.velocity.fill(0);
    this.resting = true;
    this.updateShape();
  }

  tick(dt: number, pulls: readonly Pull[]): void {
    if (this.resting && pulls.length === 0) return;
    const { cells: [cu], vertexCount, closedV } = this.grid;
    const { offset, velocity, gridUv } = this;
    const damping = Math.exp(-DAMPING * dt);
    const target = [0, 0, 0];
    let most = 0;
    for (let i = 0; i < vertexCount; i++) {
      target.fill(0);
      for (const pull of pulls) {
        const share = pull.weight(this.gridDistance(gridUv.getX(i), gridUv.getY(i), pull.u, pull.v));
        target[0]! += pull.offset.x * share;
        target[1]! += pull.offset.y * share;
        target[2]! += pull.offset.z * share;
      }
      // The open ends of a sleeve are pinned hems.
      const pinned = !closedV && (i <= cu || i >= vertexCount - cu - 1);
      for (let k = 0; k < 3; k++) {
        const at = i * 3 + k;
        if (pinned) continue;
        velocity[at] = (velocity[at]! + (target[k]! - offset[at]!) * STIFFNESS * dt) * damping;
        offset[at] = offset[at]! + velocity[at]! * dt;
        most = Math.max(most, Math.abs(offset[at]!), Math.abs(velocity[at]!) * 0.05);
      }
    }
    this.resting = pulls.length === 0 && most < REST_LIMIT;
    if (this.resting) this.settle();
    else this.updateShape();
  }

  /** Distance along the fabric between two grid points, in world units. */
  gridDistance(u0: number, v0: number, u1: number, v1: number): number {
    const { uvWorldSize, closedV } = this.grid;
    let du = Math.abs(u0 - u1);
    let dv = Math.abs(v0 - v1);
    du = Math.min(du, 1 - du);
    if (closedV) dv = Math.min(dv, 1 - dv);
    return Math.hypot(du * uvWorldSize[0], dv * uvWorldSize[1]);
  }

  /** Writes position, normal, tangent and strain from the offsets. */
  updateShape(): void {
    const { cells: [cu, cv], rest, at, keepOutside } = this.grid;
    const p = this.position.array as Float32Array;
    const { offset } = this;
    const normal = new Vector3();
    const step = new Vector3();
    for (let i = 0; i < this.grid.vertexCount; i++) {
      scratch.fromArray(rest, i * 3);
      step.fromArray(offset, i * 3);
      const length = step.length();
      if (length > REST_LIMIT) {
        const sideways = normal.fromArray(this.restNormal, i * 4).cross(step).length();
        const lift = Math.min(0.13, 0.8 * sideways);
        // In short steps, so that the fabric slides around the object instead of jumping through it.
        const steps = Math.ceil(length / 0.04);
        step.divideScalar(steps);
        for (let k = 1; k <= steps; k++) keepOutside(scratch.add(step), CLEARANCE + (lift * k) / steps);
      }
      scratch.toArray(p, i * 4);
    }
    const du = new Vector3();
    const dv = new Vector3();
    const n = new Vector3();
    const edge = (a: number, b: number) =>
      Math.hypot(p[a * 4]! - p[b * 4]!, p[a * 4 + 1]! - p[b * 4 + 1]!, p[a * 4 + 2]! - p[b * 4 + 2]!);
    const between = (out: Vector3, a: number, b: number) =>
      out.set(p[b * 4]! - p[a * 4]!, p[b * 4 + 1]! - p[a * 4 + 1]!, p[b * 4 + 2]! - p[a * 4 + 2]!).normalize();
    for (let j = 0; j <= cv; j++) {
      for (let i = 0; i <= cu; i++) {
        const vertex = j * (cu + 1) + i;
        const [left, here, right] = [at(i - 1, j), at(i, j), at(i + 1, j)];
        const [below, above] = [at(i, j - 1), at(i, j + 1)];
        between(du, left, right);
        between(dv, below, above);
        // Both edges are measured one by one: across a sharp tip the two neighbours are close together.
        const strainU = (edge(left, here) + edge(here, right)) / (distance(rest, left, here) + distance(rest, here, right));
        const strainV = (edge(below, here) + edge(here, above)) / (distance(rest, below, here) + distance(rest, here, above));
        const shear = Math.asin(Math.min(1, Math.max(-1, du.dot(dv)))) - this.restAngle[vertex]!;
        n.crossVectors(du, dv).normalize();
        this.position.setW(vertex, strainU * strainV * Math.cos(shear));
        this.normal.setXYZ(vertex, n.x, n.y, n.z);
        this.tangent.setXYZ(vertex, du.x, du.y, du.z);
        this.strain.setXYZ(vertex, strainU, strainV, shear);
      }
    }
    this.shapeVersion++;
    for (const attribute of [this.position, this.normal, this.tangent, this.strain]) attribute.needsUpdate = true;
  }

  /** First living cell on the ray. */
  pick(origin: Vec3, direction: Vec3): FabricHit | null {
    const hit = raycast(this.position.array as Float32Array, 4, this.index.array as Uint32Array, origin, direction,
      (triangle) => this.cells[triangle >> 1] === 1);
    if (!hit) return null;
    const { cells: [cu, cv] } = this.grid;
    const cell = hit.triangle >> 1;
    // Corners in index order: (0,0) (1,0) (1,1) for the first triangle, (0,0) (1,1) (0,1) for the second.
    const first = hit.triangle % 2 === 0;
    const u = ((cell % cu) + (first ? hit.b + hit.c : hit.b)) / cu;
    const v = (Math.floor(cell / cu) + (first ? hit.c : hit.b + hit.c)) / cv;
    return { distance: hit.distance, cell, u, v, position: hit.position, normal: this.surfaceAt(u, v).normal };
  }

  /** Clears the living cells whose centre is within `radius` of a grid point, plus the cell that holds the point. */
  tearAround(u: number, v: number, radius: number): number[] {
    const { cells: [cu, cv] } = this.grid;
    const own = this.cellAt(u, v);
    const torn: number[] = [];
    this.cells.forEach((alive, cell) => {
      if (!alive) return;
      const near = this.gridDistance(((cell % cu) + 0.5) / cu, (Math.floor(cell / cu) + 0.5) / cv, u, v) <= radius;
      if (near || cell === own) torn.push(cell);
    });
    for (const cell of torn) this.cells[cell] = 0;
    if (torn.length > 0) this.updateCells();
    return torn;
  }

  cellAt(u: number, v: number): number {
    const { cells: [cu, cv] } = this.grid;
    return Math.min(cv - 1, Math.floor(v * cv)) * cu + Math.min(cu - 1, Math.floor(u * cu));
  }

  cellCentre(cell: number): Vector3 {
    const { cells: [cu, cv] } = this.grid;
    return this.surfaceAt(((cell % cu) + 0.5) / cu, (Math.floor(cell / cu) + 0.5) / cv).position;
  }

  /** Interpolated point of the current shape, or of the rest shape. */
  surfaceAt(u: number, v: number, atRest = false): SurfacePoint {
    const { cells: [cu, cv], rest } = this.grid;
    const i = Math.min(cu - 1, Math.floor(u * cu));
    const j = Math.min(cv - 1, Math.floor(v * cv));
    const [fu, fv] = [u * cu - i, v * cv - j];
    const a = j * (cu + 1) + i;
    const corners = [a, a + 1, a + cu + 1, a + cu + 2];
    const weights = [(1 - fu) * (1 - fv), fu * (1 - fv), (1 - fu) * fv, fu * fv];
    const [positions, stride] = atRest ? [rest, 3] : [this.position.array as Float32Array, 4];
    const normals = atRest ? this.restNormal : (this.normal.array as Float32Array);
    const position = new Vector3();
    const normal = new Vector3();
    corners.forEach((corner, k) => {
      position.addScaledVector(scratch.fromArray(positions, corner * stride), weights[k]!);
      normal.addScaledVector(scratch.fromArray(normals, corner * 4), weights[k]!);
    });
    const edge = (from: number, to: number) =>
      new Vector3().fromArray(positions, to * stride).sub(scratch.fromArray(positions, from * stride)).normalize();
    return { position, normal: normal.normalize(), tangentU: edge(a, a + 1), tangentV: edge(a, a + cu + 1) };
  }

  /** Damage and curl follow from the torn cells alone, so a snapshot of `cells` is all that undo needs. */
  private updateCells(): void {
    const { cells: [cu, cv], closedV, at } = this.grid;
    const alive = (i: number, j: number) => {
      if (!closedV && (j < 0 || j >= cv)) return 1;
      return this.cells[((j + cv) % cv) * cu + ((i + cu) % cu)]!;
    };
    const rim = new Float32Array(this.grid.vertexCount);
    for (let j = 0; j <= cv; j++) {
      for (let i = 0; i <= cu; i++) {
        const around = alive(i - 1, j - 1) + alive(i, j - 1) + alive(i - 1, j) + alive(i, j);
        rim[j * (cu + 1) + i] = around < 4 ? 1 : 0;
      }
    }
    for (let j = 0; j <= cv; j++) {
      for (let i = 0; i <= cu; i++) {
        const vertex = j * (cu + 1) + i;
        const next = Math.max(rim[at(i - 1, j)]!, rim[at(i + 1, j)]!, rim[at(i, j - 1)]!, rim[at(i, j + 1)]!);
        const damage = Math.max(rim[vertex]!, next * 0.5);
        this.normal.setW(vertex, damage);
        this.tangent.setW(vertex, damage * damage);
      }
    }
    this.normal.needsUpdate = this.tangent.needsUpdate = true;
    const texels = this.cellMap.image.data as Uint8Array;
    for (let j = 0; j < cv; j++) {
      for (let i = 0; i < cu; i++) {
        const damage = (this.normal.getW(at(i, j)) + this.normal.getW(at(i + 1, j + 1))) / 2;
        const cell = j * cu + i;
        texels.set([this.cells[cell]! * 255, Math.round(damage * 255), 0, 0], cell * 4);
      }
    }
    this.cellMap.needsUpdate = true;
  }
}

const scratch = new Vector3();

export interface RayHit {
  readonly distance: number;
  readonly triangle: number;
  /** Barycentric weights of the second and the third corner. */
  readonly b: number;
  readonly c: number;
  readonly position: Vector3;
}

/**
 * Nearest triangle on the ray, from either side.
 * shortcut: tests every triangle, which is fine for the stub grid; use three-mesh-bvh if the stub gets large uploads.
 */
export function raycast(
  p: Float32Array, stride: number, indices: Uint32Array, origin: Vec3, direction: Vec3,
  accept: (triangle: number) => boolean = () => true,
): RayHit | null {
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = direction;
  let nearest = Infinity;
  let triangle = -1;
  let nearestB = 0;
  let nearestC = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]! * stride, b = indices[t + 1]! * stride, c = indices[t + 2]! * stride;
    const ax = p[a]!, ay = p[a + 1]!, az = p[a + 2]!;
    const e1x = p[b]! - ax, e1y = p[b + 1]! - ay, e1z = p[b + 2]! - az;
    const e2x = p[c]! - ax, e2y = p[c + 1]! - ay, e2z = p[c + 2]! - az;
    const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-14) continue;
    const sx = ox - ax, sy = oy - ay, sz = oz - az;
    const wb = (sx * hx + sy * hy + sz * hz) / det;
    if (wb < 0 || wb > 1) continue;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const wc = (dx * qx + dy * qy + dz * qz) / det;
    if (wc < 0 || wb + wc > 1) continue;
    const distance = (e2x * qx + e2y * qy + e2z * qz) / det;
    if (distance <= 0 || distance >= nearest || !accept(t / 3)) continue;
    nearest = distance;
    triangle = t / 3;
    nearestB = wb;
    nearestC = wc;
  }
  if (triangle < 0) return null;
  const position = new Vector3(...direction).multiplyScalar(nearest).add(new Vector3(...origin));
  return { distance: nearest, triangle, b: nearestB, c: nearestC, position };
}
