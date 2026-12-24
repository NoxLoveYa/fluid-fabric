// Ray hits on the fabric, found on the GPU and read back without stalling a frame.

import type { Vec3 } from '../../contracts/simulation';
import { dispatch, type GpuPool, type KernelFactory } from '../../gpu/kernel';

export const MAX_RAYS = 8;
const IN_FLIGHT = 3;
const HIT_FLOATS = 32;

export interface PickRay {
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** Hit the rest shape instead of the fabric as it is. */
  readonly atRest: boolean;
  /** Hit dead cells too. */
  readonly holes?: boolean;
}

export interface FabricHit {
  readonly distance: number;
  /** On the fabric that was asked for, with the normal pointing away from the object. */
  readonly position: Vec3;
  readonly normal: Vec3;
  /** The same place on the rest shape. */
  readonly rest: Vec3;
  /** The nearest vertex of the hit, and where it is now. */
  readonly vertex: number;
  readonly vertexPosition: Vec3;
  /** The hit in cells of the grid, around and along. */
  readonly grid: readonly [number, number];
}

export interface Picker {
  /**
   * Records a pick of up to MAX_RAYS rays. Returns how to read it after the submit, or null when every earlier read is
   * still in flight; then the caller tries again in the next frame.
   */
  record(rays: readonly PickRay[], encoder: GPUCommandEncoder, pass: () => GPUComputePassEncoder):
    (() => Promise<readonly (FabricHit | null)[]>) | null;
}

export async function createPicker(
  factory: KernelFactory, module: GPUShaderModule, pool: GpuPool,
  state: { readonly params: GPUBuffer; readonly position: GPUBuffer; readonly anchor: GPUBuffer; readonly torn: GPUBuffer },
  [around, along]: readonly [number, number],
): Promise<Picker> {
  const triangles = around * along * 2;
  const { device } = pool;
  const rayData = pool.buffer('pickRays', 16 + MAX_RAYS * 32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const best = pool.buffer('pickBest', MAX_RAYS * 2 * 4);
  const hits = pool.buffer('pickHits', MAX_RAYS * HIT_FLOATS * 4);
  const free = Array.from({ length: IN_FLIGHT }, (_, i) =>
    pool.buffer(`pickStaging${i}`, hits.size, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST));

  const bindings = {
    0: { buffer: state.params }, 1: { buffer: state.position }, 2: { buffer: state.anchor }, 3: { buffer: rayData },
    4: { buffer: best },
  };
  const torn = { buffer: state.torn };
  const [nearest, winner, report] = await Promise.all([
    factory.create(module, 'nearest', { ...bindings, 6: torn }),
    factory.create(module, 'winner', { ...bindings, 6: torn }),
    factory.create(module, 'report', { ...bindings, 5: { buffer: hits } }),
  ]);

  return {
    record(rays, encoder, pass) {
      const staging = free.pop();
      if (!staging) return null;
      const data = new ArrayBuffer(16 + rays.length * 32);
      new Uint32Array(data)[0] = rays.length;
      const floats = new Float32Array(data);
      rays.forEach((ray, i) => floats.set([...ray.origin, ray.atRest ? 1 : 0, ...ray.direction, ray.holes ? 1 : 0], 4 + i * 8));
      device.queue.writeBuffer(rayData, 0, data);
      device.queue.writeBuffer(best, 0, new Uint32Array(MAX_RAYS * 2).fill(0xffffffff));

      const compute = pass();
      dispatch(compute, nearest, Math.ceil(triangles / 64));
      dispatch(compute, winner, Math.ceil(triangles / 64));
      dispatch(compute, report, 1);
      compute.end();
      encoder.copyBufferToBuffer(hits, 0, staging, 0, rays.length * HIT_FLOATS * 4);

      return async () => {
        let mapped: ArrayBuffer;
        try {
          await staging.mapAsync(GPUMapMode.READ);
          mapped = staging.getMappedRange(); // fails too when the buffer goes just after the map
        } catch {
          return rays.map(() => null); // destroyed with its object, or the device is lost
        }
        const values = new Float32Array(mapped);
        const words = new Uint32Array(mapped);
        const result = rays.map((ray, i) => readHit(ray, values, words, i * HIT_FLOATS, around));
        staging.unmap();
        free.push(staging);
        return result;
      };
    },
  };
}

export function readHit(ray: PickRay, values: Float32Array, words: Uint32Array, at: number, around: number): FabricHit | null {
  const distance = values[at]!;
  if (!(distance >= 0)) return null;
  const [u, v] = [values[at + 1]!, values[at + 2]!];
  const weights = [1 - u - v, u, v];
  const point = (offset: number, k: number): Vec3 =>
    [values[at + offset + k * 4]!, values[at + offset + k * 4 + 1]!, values[at + offset + k * 4 + 2]!];
  const corners = [0, 1, 2].map((k) => point(8, k));
  const homes = [0, 1, 2].map((k) => point(20, k));
  const blend = (points: Vec3[]) =>
    [0, 1, 2].map((c) => points.reduce((sum, p, k) => sum + p[c]! * weights[k]!, 0)) as unknown as Vec3;
  const [a, b, c] = corners as [Vec3, Vec3, Vec3];
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
  const n = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]] as const;
  const length = Math.hypot(...n) || 1;
  const nearest = weights.indexOf(Math.max(...weights));
  // The first corner is the lowest one of the cell; the second is in its row in the lower triangle only.
  const [first, second] = [words[at + 4]!, words[at + 5]!];
  const lower = Math.floor(second / around) === Math.floor(first / around);
  const local = lower ? [u + v, v] : [u, u + v];
  return {
    grid: [(first % around) + local[0]!, Math.floor(first / around) + local[1]!],
    distance,
    position: ray.origin.map((o, k) => o + ray.direction[k]! * distance) as unknown as Vec3,
    normal: [n[0] / length, n[1] / length, n[2] / length],
    rest: blend(homes),
    vertex: words[at + 4 + nearest]!,
    vertexPosition: corners[nearest]!,
  };
}
