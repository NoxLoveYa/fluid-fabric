// The three.js objects of SimOutputs on the main thread: ordinary attributes and data textures.

import {
  BufferAttribute, ClampToEdgeWrapping, Data3DTexture, DataTexture, DynamicDrawUsage, HalfFloatType,
  InstancedBufferAttribute, LinearFilter, RepeatWrapping, RGBAFormat, RGFormat, UnsignedByteType,
  type Texture,
} from 'three/webgpu';
import { TIER_SPECS } from '../contracts/quality';
import type { TierId } from '../contracts/settings';
import type { FabricOutputs, SimOutputs } from '../contracts/simulation';
import { HALF_EXTENT } from '../geometry/distanceField';
import type { FabricGrid } from '../geometry/fabricGrid';
import { FILM, MOISTURE, STAIN } from './coupling/maps/maps';
import { type MapArrays, VOLUME } from './coupling/maps/write';
import { FILM_SIZE } from './coupling/objectFilm';
import type { FrameBuffers } from './protocol';

export interface CpuOutputs {
  readonly outputs: SimOutputs;
  /**
   * Copies a frame of the worker into the attributes, the cell map and the map that `written` names; `particles` of them
   * are alive.
   */
  apply(buffers: FrameBuffers, particles: number, written: number): void;
  /** vec4 per live particle, the 'fluid.contact' readback. */
  readonly contact: Float32Array;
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
  const { texelsPerCell } = TIER_SPECS[tier];
  const [width, height] = [cu * texelsPerCell, cv * texelsPerCell];
  const rgba = () => map(new DataTexture(new Uint16Array(width * height * 4), width, height, RGBAFormat, HalfFloatType));
  const volume = new Data3DTexture(new Uint8Array(FILM_SIZE ** 3 * 4), FILM_SIZE, FILM_SIZE, FILM_SIZE);
  volume.magFilter = volume.minFilter = LinearFilter;
  volume.needsUpdate = true;
  const fabric: FabricOutputs = {
    cells, closedV, uvWorldSize, vertexCount,
    index: own(new BufferAttribute(index, 1)), gridUv: own(new BufferAttribute(uv, 2)),
    position, normal, tangent, strain, cellMap,
    stainMap: rgba(), filmMap: rgba(),
    moistureMap: map(new DataTexture(new Uint16Array(width * height * 2), width, height, RGFormat, HalfFloatType)),
  };
  // By the bit that names it (coupling/maps/write.ts).
  const maps = new Map<number, readonly [Texture, keyof MapArrays]>([
    [STAIN, [fabric.stainMap, 'stainMap']], [FILM, [fabric.filmMap, 'filmMap']],
    [MOISTURE, [fabric.moistureMap, 'moistureMap']], [VOLUME, [volume, 'objectFilm']],
  ]);
  const capacity = TIER_SPECS[tier].maxParticles;
  const particles = () => own(new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage));
  const fluid = {
    maxCount: capacity, count: 0, drawArgs: null, position: particles(), axis: particles(), velocity: particles(),
  };
  const contact = new Float32Array(capacity * 4);
  // The fallback has neither strings nor loose threads.
  const none = () => ({ maxCount: 0, count: 0, drawArgs: null, a: empty(), b: empty() });
  return {
    outputs: {
      generation, tier, fabric,
      fluid,
      strings: none(), threads: none(),
      objectFilm: { map: own(volume), halfExtent: HALF_EXTENT },
    },
    contact,
    apply(buffers, count, written) {
      const changed = maps.get(written);
      if (changed) {
        const [texture, name] = changed;
        (texture.image as { data: Uint16Array | Uint8Array }).data.set(buffers[name]);
        texture.needsUpdate = true;
      }
      fluid.count = count;
      contact.set(buffers.particleContact);
      if (count > 0) {
        for (const [attribute, values] of [
          [fluid.position, buffers.particlePosition], [fluid.axis, buffers.particleAxis],
          [fluid.velocity, buffers.particleVelocity],
        ] as const) {
          // Only the live particles go to the graphics card.
          (attribute.array as Float32Array).set(values.subarray(0, count * 4));
          attribute.clearUpdateRanges();
          attribute.addUpdateRange(0, count * 4);
          attribute.needsUpdate = true;
        }
      }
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
