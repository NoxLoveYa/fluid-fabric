// Counts the GPU buffers and textures of a page that are alive, with their bytes. Installed before the app's scripts run.

import type { Page } from '@playwright/test';

export interface GpuResource {
  readonly kind: 'buffer' | 'texture';
  readonly label: string;
  readonly bytes: number;
  /** Format, dimension and size of a texture, such as "rgba16float 3d 128x128x128". Empty for a buffer. */
  readonly shape: string;
}

export interface GpuCounts {
  readonly buffers: number;
  readonly bufferBytes: number;
  readonly textures: number;
  readonly textureBytes: number;
  /** Objects that the garbage collector took without a call of destroy(), since the start. */
  readonly collected: number;
}

declare global {
  interface Window {
    __gpu?: { list(): GpuResource[]; counts(): GpuCounts };
  }
}

export async function trackGpu(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (typeof GPUDevice === 'undefined') return;
    const live = new Map<number, GpuResource>();
    const ids = new WeakMap<object, number>();
    let next = 0;
    let collected = 0;
    const gone = new FinalizationRegistry<number>((id) => {
      if (live.delete(id)) collected++;
    });
    const track = (object: object, resource: GpuResource) => {
      const id = next++;
      ids.set(object, id);
      live.set(id, resource);
      gone.register(object, id);
    };
    const size = (texture: GPUTextureDescriptor) => {
      const given = texture.size as number[] | GPUExtent3DDict;
      return 'width' in given
        ? [given.width, given.height ?? 1, given.depthOrArrayLayers ?? 1]
        : [given[0]!, given[1] ?? 1, given[2] ?? 1];
    };
    const texel = (format: string) =>
      /32float|32uint|32sint/.test(format) ? (format.startsWith('rgba') ? 16 : format.startsWith('rg') ? 8 : 4)
        : format.startsWith('rgba16') ? 8 : format === 'r8unorm' ? 1 : /^(r16|rg8)/.test(format) ? 2 : 4;

    const createBuffer = GPUDevice.prototype.createBuffer;
    GPUDevice.prototype.createBuffer = function (descriptor) {
      const buffer = createBuffer.call(this, descriptor);
      track(buffer, { kind: 'buffer', label: descriptor.label ?? '', bytes: descriptor.size, shape: '' });
      return buffer;
    };
    const createTexture = GPUDevice.prototype.createTexture;
    GPUDevice.prototype.createTexture = function (descriptor) {
      const texture = createTexture.call(this, descriptor);
      const [width, height, depth] = size(descriptor) as [number, number, number];
      let bytes = 0;
      for (let mip = 0; mip < (descriptor.mipLevelCount ?? 1); mip++) {
        const deep = descriptor.dimension === '3d' ? Math.max(1, depth >> mip) : depth;
        bytes += Math.max(1, width >> mip) * Math.max(1, height >> mip) * deep * texel(descriptor.format);
      }
      track(texture, {
        kind: 'texture', label: descriptor.label ?? '', bytes: bytes * (descriptor.sampleCount ?? 1),
        shape: `${descriptor.format} ${descriptor.dimension ?? '2d'} ${width}x${height}x${depth}`,
      });
      return texture;
    };
    for (const type of [GPUBuffer, GPUTexture]) {
      const destroy = type.prototype.destroy;
      type.prototype.destroy = function (this: GPUBuffer & GPUTexture) {
        const id = ids.get(this);
        if (id !== undefined) live.delete(id);
        destroy.call(this);
      };
    }
    window.__gpu = {
      list: () => [...live.values()],
      counts() {
        const counts = { buffers: 0, bufferBytes: 0, textures: 0, textureBytes: 0, collected };
        for (const { kind, bytes } of live.values()) {
          if (kind === 'buffer') {
            counts.buffers++;
            counts.bufferBytes += bytes;
          } else {
            counts.textures++;
            counts.textureBytes += bytes;
          }
        }
        return counts;
      },
    };
  });
}
