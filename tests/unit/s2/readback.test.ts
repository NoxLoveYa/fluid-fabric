import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readBuffer, readTexture } from '../../../src/gpu/readback';

beforeAll(() => {
  for (const name of ['GPUBufferUsage', 'GPUMapMode']) vi.stubGlobal(name, new Proxy({}, { get: () => 1 }));
});

function lostDevice() {
  const destroy = vi.fn();
  const device = {
    createBuffer: () => ({ mapAsync: () => Promise.reject(new Error('lost')), destroy }),
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, copyTextureToBuffer() {}, finish: () => ({}) }),
    queue: { submit() {} },
  } as unknown as GPUDevice;
  return { device, destroy };
}

describe('a readback that fails', () => {
  it('destroys the staging buffer of a buffer', async () => {
    const { device, destroy } = lostDevice();
    await expect(readBuffer(device, { size: 16 } as GPUBuffer)).rejects.toThrow('lost');
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('destroys the staging buffer of a texture', async () => {
    const { device, destroy } = lostDevice();
    const texture = { format: 'rgba8unorm', width: 1, height: 1, depthOrArrayLayers: 1 } as GPUTexture;
    await expect(readTexture(device, texture)).rejects.toThrow('lost');
    expect(destroy).toHaveBeenCalledOnce();
  });
});
