// All GPU resources of the simulation. The layouts follow "Data layouts inside the simulation".

import { gridTriangles, type FabricGrid } from '../geometry/fabricGrid';
import { emptySdf, type SdfData } from '../geometry/knot';
import { WEAVE_TILE_SIZE } from '../geometry/weave';

export const PARTICLE_CELLS = 131072;
export const FABRIC_CELLS = 65536;
/** A count and up to 64 indices: a disordered fluid at rest density has about 44 within the kernel radius. */
export const NEIGHBOUR_STRIDE = 65;
export const STEP_BYTES = 30 * 16;

export type SimBuffers = ReturnType<typeof createBuffers>;

export function createBuffers(device: GPUDevice, grid: FabricGrid, particles: number, substepsPerFrame: number) {
  const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  const made: GPUBuffer[] = [];
  const buffer = (label: string, size: number, usage = storage) => {
    const result = device.createBuffer({ label, size, usage });
    made.push(result);
    return result;
  };
  const filled = (label: string, data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, usage = storage) => {
    const result = buffer(label, data.byteLength, usage);
    device.queue.writeBuffer(result, 0, data);
    return result;
  };
  const uniform = (label: string, size: number) => buffer(label, size, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const vertices = grid.nu * grid.nv;

  return {
    sim: uniform('sim', 13 * 16),
    steps: Array.from({ length: substepsPerFrame }, (_, i) => uniform(`step${i}`, STEP_BYTES)),

    slotPosition: buffer('slotPosition', particles * 16),
    slotVelocity: buffer('slotVelocity', particles * 16),
    slotNearest: buffer('slotNearest', particles * 4),
    predicted: buffer('predicted', particles * 16),
    start: buffer('start', particles * 16),
    sortedSlot: buffer('sortedSlot', particles * 4),
    particleCells: buffer('particleCells', PARTICLE_CELLS * 4),
    particleSums: buffer('particleSums', 514 * 4),
    neighbours: buffer('neighbours', particles * NEIGHBOUR_STRIDE * 4),
    lambda: buffer('lambda', particles * 4),
    delta: buffer('delta', particles * 16),
    sortedVelocity: buffer('sortedVelocity', particles * 16),
    contact: buffer('contact', particles * 16),
    springs: buffer('springs', particles * 8 * 8),
    slotSorted: buffer('slotSorted', particles * 4),
    axes: buffer('axes', particles * 16),

    position: filled('fabricPosition', grid.positions),
    previous: filled('fabricPrevious', grid.positions),
    anchor: filled('fabricAnchor', grid.anchors),
    rest: filled('fabricRest', grid.rest),
    normals: buffer('fabricNormals', vertices * 16),
    impulse: buffer('fabricImpulse', vertices * 16),
    fabricCells: buffer('fabricCells', FABRIC_CELLS * 4),
    fabricSums: buffer('fabricSums', 514 * 4),
    fabricSorted: buffer('fabricSorted', vertices * 4),
    triangles: filled('triangles', gridTriangles(grid), GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST),

    stats: buffer('stats', 16),

    destroy(): void {
      for (const b of made) b.destroy();
    },
  };
}

export function createSdfTexture(device: GPUDevice, sdf: SdfData = emptySdf()): GPUTexture {
  const n = sdf.resolution;
  const texture = device.createTexture({
    size: [n, n, n], dimension: '3d', format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture }, new Float16Array(sdf.data), { bytesPerRow: n * 8, rowsPerImage: n }, [n, n, n]);
  return texture;
}

export function createTileTexture(device: GPUDevice, data: Uint8Array<ArrayBuffer>): GPUTexture {
  const size = [WEAVE_TILE_SIZE, WEAVE_TILE_SIZE];
  const texture = device.createTexture({
    size, format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture }, data, { bytesPerRow: WEAVE_TILE_SIZE * 4 }, size);
  return texture;
}
