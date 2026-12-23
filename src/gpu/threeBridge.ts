// Shares GPU buffers and textures between three.js, which draws them, and the compute kernels, which write them.
// This is the only file that depends on three.js internals (r188): the attribute manager of the renderer.

import {
  ClampToEdgeWrapping, ExternalTexture, LinearFilter, RepeatWrapping, type BufferAttribute, type WebGPURenderer,
} from 'three/webgpu';
import type { GpuPool } from './kernel';

/** AttributeType in three/src/renderers/common/Constants.js, which the package does not export. */
const ATTRIBUTE_TYPE = { storage: 3, indirect: 4 } as const;

interface Internals {
  readonly _attributes: { update(attribute: BufferAttribute, type: number): void };
  readonly backend: { get(attribute: BufferAttribute): { buffer?: GPUBuffer } };
}

/**
 * Creates the GPU buffer of a storage attribute now, through the renderer, so that three.js uses the same buffer when
 * it draws it. Destroying the pool disposes the attribute, which destroys the buffer. A geometry that still holds the
 * attribute must let go of it before it is disposed, or it destroys the buffer as well.
 */
export function sharedBuffer(
  renderer: WebGPURenderer, pool: GpuPool, attribute: BufferAttribute, type: keyof typeof ATTRIBUTE_TYPE = 'storage',
): GPUBuffer {
  const { _attributes, backend } = renderer as unknown as Internals;
  _attributes.update(attribute, ATTRIBUTE_TYPE[type]);
  const { buffer } = backend.get(attribute);
  if (!buffer) throw new Error('three.js made no buffer for the attribute');
  pool.ownBuffer(() => attribute.dispose());
  return buffer;
}

export interface SharedTexture {
  readonly texture: ExternalTexture;
  readonly gpu: GPUTexture;
}

export interface SharedTextureOptions {
  readonly label: string;
  /** Width, height, and for a volume the depth. */
  readonly size: readonly [number, number] | readonly [number, number, number];
  readonly format: GPUTextureFormat;
  readonly repeat?: readonly [u: boolean, v: boolean];
}

const STORAGE_FORMATS: readonly GPUTextureFormat[] = ['rgba8unorm', 'rgba16float'];

/** A zeroed texture that three.js samples and the simulation may render into; compute may write it too, but not rg16float. */
export function sharedTexture(pool: GpuPool, { label, size, format, repeat = [false, false] }: SharedTextureOptions): SharedTexture {
  const volume = size.length === 3;
  const storage = STORAGE_FORMATS.includes(format) ? GPUTextureUsage.STORAGE_BINDING : 0;
  const gpu = pool.device.createTexture({
    label, format, size: [...size], dimension: volume ? '3d' : '2d',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | storage
      | (volume ? 0 : GPUTextureUsage.RENDER_ATTACHMENT),
  });
  const texture = new ExternalTexture(gpu);
  texture.name = label;
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.wrapS = repeat[0] ? RepeatWrapping : ClampToEdgeWrapping;
  texture.wrapT = repeat[1] ? RepeatWrapping : ClampToEdgeWrapping;
  // The node builder of three.js picks texture_3d by this flag, which ExternalTexture does not have.
  if (volume) Object.assign(texture, { is3DTexture: true });
  pool.own(() => {
    texture.dispose();
    gpu.destroy();
  });
  return { texture, gpu };
}
