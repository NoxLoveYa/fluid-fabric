import { beforeAll, expect, test } from 'vitest';
import { createFrameBatch } from '../../../src/render/frameBatch';

/** A queue that really copies and a "pass" that notes what a buffer holds when the GPU gets to it. */
type Fake = { readonly label: string; readonly bytes: Uint8Array };
type Command = () => void;
let submits = 0;
class Queue {
  submit(commands: Iterable<Command>) {
    submits++;
    for (const command of commands) command();
  }
  writeBuffer(buffer: Fake, offset: number, data: ArrayBuffer | Uint8Array, from = 0, count?: number) {
    const unit = ArrayBuffer.isView(data) ? data.BYTES_PER_ELEMENT : 1;
    const all = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    buffer.bytes.set(all.slice(from * unit, count === undefined ? undefined : (from + count) * unit), offset);
  }
  writeTexture() {}
  copyExternalImageToTexture() {}
}
const createBuffer = ({ label = '', size }: { label?: string; size: number }) => ({ label, bytes: new Uint8Array(size), destroy() {} });
const device = () => ({
  queue: new Queue(),
  createBuffer,
  createCommandEncoder() {
    const list: Command[] = [];
    return {
      copyBufferToBuffer: (from: Fake, at: number, to: Fake, offset: number, size: number) => list.push(() => to.bytes.set(from.bytes.slice(at, at + size), offset)),
      finish: () => () => list.forEach((command) => command()),
    };
  },
});

beforeAll(() => Object.assign(globalThis, { GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8 } }));

test('every pass sees the values that were written before it, and all go in one submit', () => {
  const gpu = device();
  const batch = createFrameBatch(gpu as unknown as GPUDevice);
  const uniforms = createBuffer({ size: 200_000 });
  const seen: number[] = [];
  const queue = gpu.queue as unknown as { submit(c: Command[]): void; writeBuffer(...v: unknown[]): void };
  for (let frame = 0; frame < 2; frame++) {
    [submits, seen.length] = [0, 0];
    batch.run(() => {
      for (let pass = 1; pass <= 5; pass++) {
        const values = new Float32Array(20_000).fill(pass);
        // Large enough that the upload buffer has to grow, and with an offset counted in elements.
        queue.writeBuffer(uniforms, 0, values, 4, 19_000);
        values.fill(-1);
        queue.submit([() => seen.push(new Float32Array(uniforms.bytes.buffer)[18_999]!)]);
      }
    });
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(submits).toBe(1);
  }
});

test('the queue is itself again after a frame, also after one that fails', () => {
  const gpu = device();
  const batch = createFrameBatch(gpu as unknown as GPUDevice);
  expect(() => batch.run(() => {
    throw new Error('stop');
  })).toThrow('stop');
  expect(Object.keys(gpu.queue)).toEqual([]);
});
