// What the renderer reads of the fabric: vertex buffers with duplicated seams, the cell map and the three fabric maps.

import { BufferAttribute, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';
import type { FabricOutputs } from '../../contracts/simulation';
import { sharedBuffer, sharedTexture } from '../../gpu/threeBridge';
import type { GpuPool } from '../../gpu/kernel';

export interface RenderGrid {
  readonly cells: readonly [number, number];
  readonly closedV: boolean;
  readonly uvWorldSize: readonly [number, number];
}

/** The GPU side of the outputs, for the kernels and readback. */
export interface FabricResources {
  readonly outputs: FabricOutputs;
  readonly buffers: { readonly position: GPUBuffer; readonly normal: GPUBuffer; readonly tangent: GPUBuffer; readonly strain: GPUBuffer };
  readonly textures: { readonly cellMap: GPUTexture; readonly stainMap: GPUTexture; readonly filmMap: GPUTexture; readonly moistureMap: GPUTexture };
}

export function createFabricResources(
  renderer: WebGPURenderer, pool: GpuPool, { cells, closedV, uvWorldSize }: RenderGrid, texelsPerCell: number,
): FabricResources {
  const [cu, cv] = cells;
  const columns = cu + 1;
  const vertexCount = columns * (cv + 1);

  const index = new Uint32Array(cu * cv * 6);
  const uv = new Float32Array(vertexCount * 2);
  for (let j = 0; j <= cv; j++) {
    for (let i = 0; i <= cu; i++) {
      const a = j * columns + i;
      uv.set([i / cu, j / cv], a * 2);
      if (i < cu && j < cv) index.set([a, a + 1, a + columns + 1, a, a + columns + 1, a + columns], (j * cu + i) * 6);
    }
  }
  // Three.js uploads these two itself, when it first draws them.
  const indexAttribute = new BufferAttribute(index, 1);
  const uvAttribute = new BufferAttribute(uv, 2);
  pool.own(() => {
    indexAttribute.dispose();
    uvAttribute.dispose();
  });

  const vertex = () => {
    const attribute = new StorageBufferAttribute(vertexCount, 4);
    return { attribute, buffer: sharedBuffer(renderer, pool, attribute) };
  };
  const [position, normal, tangent, strain] = [vertex(), vertex(), vertex(), vertex()];

  const repeat = [true, closedV] as const;
  const map = (label: string, format: GPUTextureFormat, perCell: number) =>
    sharedTexture(pool, { label, format, size: [cu * perCell, cv * perCell], repeat });
  const cellMap = map('cellMap', 'rgba8unorm', 1);
  // Every cell starts alive: R is 1.
  const alive = new Uint8Array(cu * cv * 4);
  for (let i = 0; i < alive.length; i += 4) alive[i] = 255;
  pool.device.queue.writeTexture({ texture: cellMap.gpu }, alive, { bytesPerRow: cu * 4 }, [cu, cv]);
  // Part S5 writes these three; until then they are empty.
  const stainMap = map('stainMap', 'rgba16float', texelsPerCell);
  const filmMap = map('filmMap', 'rgba16float', texelsPerCell);
  const moistureMap = map('moistureMap', 'rg16float', texelsPerCell);

  return {
    outputs: {
      cells, closedV, uvWorldSize, vertexCount, index: indexAttribute, gridUv: uvAttribute,
      position: position.attribute, normal: normal.attribute, tangent: tangent.attribute, strain: strain.attribute,
      cellMap: cellMap.texture, stainMap: stainMap.texture, filmMap: filmMap.texture, moistureMap: moistureMap.texture,
    },
    buffers: { position: position.buffer, normal: normal.buffer, tangent: tangent.buffer, strain: strain.buffer },
    textures: { cellMap: cellMap.gpu, stainMap: stainMap.gpu, filmMap: filmMap.gpu, moistureMap: moistureMap.gpu },
  };
}
