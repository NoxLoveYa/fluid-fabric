import { describe, expect, it } from 'vitest';
import { GpuPool } from '../../../src/gpu/kernel';

function fakeDevice() {
  const destroyed: string[] = [];
  const device = {
    createBuffer: ({ label }: { label: string }) => ({ destroy: () => destroyed.push(label) }),
    queue: { writeBuffer: () => {} },
  } as unknown as GPUDevice;
  return { device, destroyed };
}

describe('GpuPool', () => {
  it('counts the buffers of every scope, and destroys each once', () => {
    const { device, destroyed } = fakeDevice();
    const pool = new GpuPool(device);
    pool.buffer('kept', 16);
    const object = pool.scope();
    object.buffer('made', new Float32Array(4));
    object.ownBuffer(() => destroyed.push('other'));
    expect(pool.liveBuffers).toBe(3);
    object.destroy();
    object.destroy();
    expect(pool.liveBuffers).toBe(1);
    expect(destroyed).toEqual(['made', 'other']);
    pool.destroy();
    expect(pool.liveBuffers).toBe(0);
  });
});
