// The three.js objects of SimOutputs on the main thread: ordinary attributes and data textures.

import {
  BufferAttribute, ClampToEdgeWrapping, Data3DTexture, DataTexture, DynamicDrawUsage, HalfFloatType,
  InstancedBufferAttribute, LinearFilter, RepeatWrapping, RGBAFormat, RGFormat, UnsignedByteType,
  type Texture,
} from 'three/webgpu';
import type { TierId } from '../contracts/settings';
import type { FabricOutputs, SimOutputs } from '../contracts/simulation';
import { HALF_EXTENT } from '../geometry/distanceField';
import type { FabricGrid } from '../geometry/fabricGrid';
import type { FrameBuffers } from './protocol';

export interface CpuOutputs {
  readonly outputs: SimOutputs;
  /** Copies a frame of the worker into the attributes and the cell map. */
  apply(buffers: FrameBuffers): void;
  dispose(): void;
}

export function createOutputs({ cells, closedV, uvWorldSize }: FabricGrid, tier: TierId, generation: number): CpuOutputs {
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
  const disposables: { dispose(): void }[] = [];
  const own = <T extends object>(thing: T): T => {
    disposables.push(thing as { dispose(): void });
    return thing;
  };
  const vertex = () => own(new BufferAttribute(new Float32Array(vertexCount * 4), 4).setUsage(DynamicDrawUsage));
  const empty = () => own(new InstancedBufferAttribute(new Float32Array(4), 4));
  const map = <T extends Texture>(texture: T): T => {
    texture.magFilter = texture.minFilter = LinearFilter;
    texture.wrapS = RepeatWrapping;
    texture.wrapT = closedV ? RepeatWrapping : ClampToEdgeWrapping;
    texture.needsUpdate = true;
    return own(texture);
  };

  const [position, normal, tangent, strain] = [vertex(), vertex(), vertex(), vertex()];
  const cellMap = map(new DataTexture(new Uint8Array(cu * cv * 4), cu, cv, RGBAFormat, UnsignedByteType));
  // Part S7b fills the three maps and the film of the object; until then one empty texel is enough.
  const rgba = () => map(new DataTexture(new Uint16Array(4), 1, 1, RGBAFormat, HalfFloatType));
  const volume = new Data3DTexture(new Uint8Array(4), 1, 1, 1);
  volume.magFilter = volume.minFilter = LinearFilter;
  volume.needsUpdate = true;
  const fabric: FabricOutputs = {
    cells, closedV, uvWorldSize, vertexCount,
    index: own(new BufferAttribute(index, 1)), gridUv: own(new BufferAttribute(uv, 2)),
    position, normal, tangent, strain, cellMap,
    stainMap: rgba(), filmMap: rgba(),
    moistureMap: map(new DataTexture(new Uint16Array(2), 1, 1, RGFormat, HalfFloatType)),
  };
  // No fluid yet, and the fallback has neither strings nor loose threads.
  const none = () => ({ maxCount: 0, count: 0, drawArgs: null, a: empty(), b: empty() });
  return {
    outputs: {
      generation, tier, fabric,
      fluid: { maxCount: 0, count: 0, drawArgs: null, position: empty(), axis: empty(), velocity: empty() },
      strings: none(), threads: none(),
      objectFilm: { map: own(volume), halfExtent: HALF_EXTENT },
    },
    apply(buffers) {
      for (const [attribute, values] of [
        [position, buffers.position], [normal, buffers.normal], [tangent, buffers.tangent], [strain, buffers.strain],
      ] as const) {
        attribute.array.set(values);
        attribute.needsUpdate = true;
      }
      // A cell map that is as it was is not uploaded again.
      const data = cellMap.image.data as Uint8Array;
      if (data.some((value, i) => value !== buffers.cellMap[i])) {
        data.set(buffers.cellMap);
        cellMap.needsUpdate = true;
      }
    },
    dispose() {
      for (const thing of disposables) thing.dispose?.();
    },
  };
}
